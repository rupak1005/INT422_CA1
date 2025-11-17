`
import asyncio, tempfile, queue, time, re, json, os, subprocess
import numpy as np
import sounddevice as sd
from pydub import AudioSegment
from faster_whisper import WhisperModel
import ollama
import edge_tts
import requests
import feedparser
import pvporcupine

ACCESS_KEY = "wmyMObJk4NMUbjRk0IRbncAYsMKWRCm9+rVQt2UOiLQ5zOd0RSGPZw=="  # your key here

def wait_for_wake_word(keyword="jarvis"):
    porcupine = pvporcupine.create(
        access_key=ACCESS_KEY,
        keywords=[keyword]
    )

    print(f"Listening for wake word '{keyword}'...")

    try:
        with sd.RawInputStream(
            samplerate=porcupine.sample_rate,
            blocksize=porcupine.frame_length,
            dtype='int16',
            channels=1
        ) as stream:

            while True:
                pcm = stream.read(porcupine.frame_length)[0]
                pcm = np.frombuffer(pcm, dtype=np.int16)

                result = porcupine.process(pcm)
                if result >= 0:
                    print("Wake word detected!")
                    return True

    finally:
        porcupine.delete()


LANG_TO_VOICE = {"en": "en-US-AriaNeural"}

def pick_voice(lang):
    return LANG_TO_VOICE.get(lang, LANG_TO_VOICE["en"])

def record(seconds=7, samplerate=16000):
    q = queue.Queue()
    def cb(indata, frames, t, status): q.put(indata.copy())
    with sd.InputStream(channels=1, samplerate=samplerate, callback=cb):
        frames=[]; start=time.time()
        while time.time()-start < seconds: frames.append(q.get())
        audio=np.concatenate(frames,axis=0).flatten()
    seg=AudioSegment(audio.tobytes(), frame_rate=samplerate, sample_width=audio.dtype.itemsize, channels=1)
    tmp=tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
    seg.export(tmp.name, format="wav")
    return tmp.name

async def speak_edge(text):
    voice = pick_voice("en")
    outfile = tempfile.NamedTemporaryFile(suffix=".mp3", delete=False).name
    await edge_tts.Communicate(text, voice).save(outfile)
    seg = AudioSegment.from_file(outfile)
    audio = np.array(seg.get_array_of_samples()).astype(np.float32)/32768.0
    sd.play(audio, seg.frame_rate); sd.wait()

def speak_piper(text):
    voice_path = os.environ.get("PIPER_VOICE", "").strip()
    if not voice_path or not os.path.exists(voice_path): return False
    piper_bin = os.environ.get("PIPER_BIN", "piper")
    tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False).name
    try:
        p = subprocess.run([piper_bin, "-m", voice_path, "-f", tmp], input=text.encode("utf-8"), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if p.returncode != 0: return False
        seg = AudioSegment.from_file(tmp)
        audio = np.array(seg.get_array_of_samples()).astype(np.float32)/32768.0
        sd.play(audio, seg.frame_rate); sd.wait()
        return True
    except Exception:
        return False

async def speak(text):
    if not speak_piper(text):
        await speak_edge(text)

def geocode(city):
    u = "https://geocoding-api.open-meteo.com/v1/search"
    r = requests.get(u, params={"name": city, "count": 1, "language": "en", "format": "json"}, timeout=10)
    j = r.json()
    if not j.get("results"): return None
    g = j["results"][0]
    return {"name": g.get("name"), "country": g.get("country"), "lat": g.get("latitude"), "lon": g.get("longitude"), "tz": g.get("timezone")}

def fetch_weather(city):
    g = geocode(city)
    if not g: return None
    u = "https://api.open-meteo.com/v1/forecast"
    r = requests.get(u, params={"latitude": g["lat"], "longitude": g["lon"], "current_weather": "true"}, timeout=10)
    j = r.json()
    cw = j.get("current_weather", {})
    if not cw: return None
    return {"place": f'{g["name"]}, {g["country"]}', "temp_c": cw.get("temperature"), "windspeed": cw.get("windspeed"), "time": cw.get("time"), "tz": g["tz"]}

def fetch_time(city):
    g = geocode(city)
    if not g:
        return None

    main_url = f"http://worldtimeapi.org/api/timezone/{g['tz']}"
    backup_url = "https://timeapi.io/api/Time/current/zone?timeZone=" + g["tz"]

    # First attempt - WorldTimeAPI
    try:
        r = requests.get(main_url, timeout=6)
        try:
            j = r.json()
            dt = j.get("datetime")
            if dt:
                return {"place": f'{g["name"]}, {g["country"]}', "datetime": dt, "tz": g["tz"]}
        except:
            pass
    except:
        pass

    # Second attempt - TimeAPI.io (free, no key)
    try:
        r2 = requests.get(backup_url, timeout=6)
        j2 = r2.json()
        dt2 = j2.get("dateTime")
        if dt2:
            return {"place": f'{g["name"]}, {g["country"]}', "datetime": dt2, "tz": g["tz"]}
    except:
        pass

    return None

def fetch_news(topic=None, limit=5):
    if topic and topic.strip():
        q = re.sub(r"\s+", "+", topic.strip())
        url = f"https://news.google.com/rss/search?q={q}"
    else:
        url = "https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en"
    feed = feedparser.parse(url)
    out = []
    for e in feed.entries[:limit]:
        out.append({"title": e.title, "link": e.link, "published": getattr(e, "published", "")})
    return out

def detect_intent(text):
    t = text.lower().strip()
    m = re.search(r"(weather|temperature) in ([a-zA-Z\s]+)", t)
    if m: return ("weather", m.group(2).strip())
    m = re.search(r"(time) in ([a-zA-Z\s]+)", t)
    if m: return ("time", m.group(2).strip())
    m = re.search(r"(news|headlines) about ([a-zA-Z0-9\s]+)", t)
    if m: return ("news_topic", m.group(2).strip())
    if "news" in t or "headlines" in t: return ("news", None)
    return ("chat", None)

def llm_reply(text):
    prompt = "You are an English voice assistant. Answer concisely in English.\n\nUser: "+text+"\nAssistant:"
    out = ollama.generate(model="llama3.1:8b", prompt=prompt)
    return out["response"]

def format_weather(w):
    return f'The temperature in {w["place"]} is {w["temp_c"]}°C with wind {w["windspeed"]} m/s. Time: {w["time"]} ({w["tz"]}).'

def format_time(ti):
    return f'Local time in {ti["place"]} is {ti["datetime"]} ({ti["tz"]}).'

def format_news(items):
    if not items: return "No news found."
    s = []
    for i, it in enumerate(items, 1):
        s.append(f'{i}. {it["title"]}')
    return "\n".join(s)

def handle_tools(text):
    intent, arg = detect_intent(text)
    if intent == "weather":
        w = fetch_weather(arg)
        return format_weather(w) if w else "Couldn't get weather."
    if intent == "time":
        ti = fetch_time(arg)
        return format_time(ti) if ti else "Couldn't get time."
    if intent == "news":
        n = fetch_news(None, 5)
        return format_news(n)
    if intent == "news_topic":
        n = fetch_news(arg, 5)
        return format_news(n)
    return None

def main():
    print("Loading Whisper (CPU, English only)...")
    model = WhisperModel("medium.en", device="cpu")
    print("Wake word active. Say 'Jarvis' to start speaking.")

    while True:
        # 1️⃣ Wait for wake word
        wait_for_wake_word("jarvis")

        # 2️⃣ Wake word detected → now record the user command
        print("Wake word detected! Listening for your command...")
        wav = record(7, 16000)

        # 3️⃣ Transcribe
        print("Transcribing...")
        segments, info = model.transcribe(
            wav,
            beam_size=1,
            vad_filter=True,
            language="en"
        )
        text = "".join([s.text for s in segments]).strip()

        if not text:
            print("No speech detected.")
            continue

        print("You:", text)

        # 4️⃣ Tool handling or LLM response
        tool = handle_tools(text)
        if tool:
            reply = tool
        else:
            reply = llm_reply(text)

        print("Assistant:", reply)

        # 5️⃣ Speak out the reply
        asyncio.run(speak(reply))


if __name__ == "__main__":
    main()`