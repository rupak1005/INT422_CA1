import asyncio
import tempfile
import queue
import time
import re
import json
import os
import subprocess
import threading
from flask import Flask, request, jsonify
from flask_cors import CORS
import numpy as np
import sounddevice as sd
import soundfile as sf
from faster_whisper import WhisperModel
import ollama
import edge_tts
import requests
import feedparser
import pvporcupine
from werkzeug.utils import secure_filename

app = Flask(__name__)
CORS(app)

ACCESS_KEY = "wmyMObJk4NMUbjRk0IRbncAYsMKWRCm9+rVQt2UOiLQ5zOd0RSGPZw=="

# Global model instances (cached for performance)
whisper_model = None
porcupine_instance = None

# Simple response cache for common queries (LRU-like, max 50 entries)
response_cache = {}
cache_max_size = 50

def init_whisper():
    global whisper_model
    if whisper_model is None:
        print("Loading Whisper (CPU, English only, base model for lightweight operation)...")
        # Using base.en instead of medium.en for faster CPU processing
        whisper_model = WhisperModel("base.en", device="cpu", compute_type="int8")
        print("Whisper model loaded!")
    return whisper_model

def get_porcupine():
    """Get or create cached Porcupine instance for wake word detection"""
    global porcupine_instance
    if porcupine_instance is None:
        try:
            porcupine_instance = pvporcupine.create(
                access_key=ACCESS_KEY,
                keywords=["jarvis"]
            )
            print("Porcupine instance created and cached!")
        except Exception as e:
            print(f"Error creating Porcupine instance: {e}")
            return None
    return porcupine_instance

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
    tmp=tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
    sf.write(tmp.name, audio, samplerate)
    tmp.close()
    return tmp.name

async def speak_edge(text):
    voice = pick_voice("en")
    outfile = tempfile.NamedTemporaryFile(suffix=".mp3", delete=False).name
    await edge_tts.Communicate(text, voice).save(outfile)
    # Use ffmpeg via subprocess to convert MP3 to WAV, then load with soundfile
    wav_file = tempfile.NamedTemporaryFile(suffix=".wav", delete=False).name
    try:
        subprocess.run(['ffmpeg', '-i', outfile, '-y', wav_file], 
                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        audio, samplerate = sf.read(wav_file)
        audio = audio.astype(np.float32)
        if len(audio.shape) > 1:
            audio = audio[:, 0]  # Take first channel if stereo
        sd.play(audio, samplerate)
        sd.wait()
        os.unlink(wav_file)
    except (subprocess.CalledProcessError, FileNotFoundError):
        # Fallback: try to load MP3 directly (requires ffmpeg)
        try:
            audio, samplerate = sf.read(outfile)
            audio = audio.astype(np.float32)
            if len(audio.shape) > 1:
                audio = audio[:, 0]
            sd.play(audio, samplerate)
            sd.wait()
        except:
            print("Warning: Could not play audio. Make sure ffmpeg is installed.")
    finally:
        if os.path.exists(outfile):
            os.unlink(outfile)

def speak_piper(text):
    voice_path = os.environ.get("PIPER_VOICE", "").strip()
    if not voice_path or not os.path.exists(voice_path): return False
    piper_bin = os.environ.get("PIPER_BIN", "piper")
    tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False).name
    try:
        p = subprocess.run([piper_bin, "-m", voice_path, "-f", tmp], input=text.encode("utf-8"), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if p.returncode != 0: return False
        audio, samplerate = sf.read(tmp)
        audio = audio.astype(np.float32)
        if len(audio.shape) > 1:
            audio = audio[:, 0]  # Take first channel if stereo
        sd.play(audio, samplerate)
        sd.wait()
        os.unlink(tmp)
        return True
    except Exception as e:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except:
                pass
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
    global response_cache
    
    # Normalize text for caching (lowercase, strip)
    cache_key = text.lower().strip()
    
    # Check cache first
    if cache_key in response_cache:
        return response_cache[cache_key]
    
    try:
        prompt = "You are an English voice assistant. Answer concisely in English.\n\nUser: "+text+"\nAssistant:"
        # Using smaller models for CPU-only operation with optimized parameters for speed
        # Options: "llama3.2:1b", "phi3:mini", "tinyllama", "qwen2:0.5b"
        # Optimized parameters: num_predict limits response length, temperature=0 for faster deterministic output
        try:
            out = ollama.generate(
                model="llama3.2:1b", 
                prompt=prompt,
                options={
                    "num_predict": 150,  # Limit response length for faster generation
                    "temperature": 0.0,  # Deterministic, faster
                    "top_p": 0.9,  # Nucleus sampling for speed
                }
            )
        except:
            try:
                out = ollama.generate(
                    model="tinyllama", 
                    prompt=prompt,
                    options={
                        "num_predict": 150,
                        "temperature": 0.0,
                        "top_p": 0.9,
                    }
                )
            except:
                out = ollama.generate(
                    model="phi3:mini", 
                    prompt=prompt,
                    options={
                        "num_predict": 150,
                        "temperature": 0.0,
                        "top_p": 0.9,
                    }
                )
        response = out["response"]
        
        # Cache the response (simple LRU: remove oldest if cache is full)
        if len(response_cache) >= cache_max_size:
            # Remove first (oldest) entry
            first_key = next(iter(response_cache))
            del response_cache[first_key]
        response_cache[cache_key] = response
        
        return response
    except Exception as e:
        return f"I'm having trouble connecting to the language model. Error: {str(e)}"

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

@app.route('/api/status', methods=['GET'])
def get_status():
    """Return the current status of the assistant"""
    return jsonify({
        "model": "llama3.2:1b (CPU-optimized)",
        "wake_word": "jarvis",
        "status": "ready",
        "whisper_model": "base.en (lightweight)"
    })

@app.route('/api/wake-word', methods=['POST'])
def check_wake_word():
    """Check if wake word is present in audio"""
    try:
        if 'audio' not in request.files:
            return jsonify({"detected": False, "error": "No audio file provided"}), 400
        
        audio_file = request.files['audio']
        if audio_file.filename == '':
            return jsonify({"detected": False, "error": "Empty audio file"}), 400

        # Save uploaded file temporarily
        temp_audio = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        audio_file.save(temp_audio.name)
        temp_audio.close()

        # Use cached Porcupine instance for wake word detection (much faster)
        try:
            porcupine = get_porcupine()
            if porcupine is None:
                raise Exception("Failed to initialize Porcupine")
            
            # Read audio file and convert to format Porcupine expects
            audio_data, sample_rate = sf.read(temp_audio.name)
            # Convert to mono if stereo
            if len(audio_data.shape) > 1:
                audio_data = audio_data[:, 0]
            # Resample to Porcupine's sample rate if needed
            if sample_rate != porcupine.sample_rate:
                # Simple resampling (for production, use scipy.signal.resample)
                ratio = porcupine.sample_rate / sample_rate
                new_length = int(len(audio_data) * ratio)
                indices = np.linspace(0, len(audio_data) - 1, new_length)
                audio_data = np.interp(indices, np.arange(len(audio_data)), audio_data)
            # Convert to int16
            audio_data = (audio_data * 32768).astype(np.int16)
            
            # Process in chunks (optimized: check first few chunks only for speed)
            frame_length = porcupine.frame_length
            detected = False
            max_chunks = min(50, len(audio_data) // frame_length)  # Limit processing for speed
            
            for i in range(0, min(len(audio_data) - frame_length, max_chunks * frame_length), frame_length):
                frame = audio_data[i:i + frame_length]
                if len(frame) == frame_length:
                    result = porcupine.process(frame)
                    if result >= 0:
                        detected = True
                        break
            
            os.unlink(temp_audio.name)
            
            return jsonify({"detected": detected})
        except Exception as e:
            print(f"Error in wake word detection: {e}")
            os.unlink(temp_audio.name)
            # Fallback: use simple keyword matching in transcription
            try:
                model = init_whisper()
                segments, _ = model.transcribe(
                    temp_audio.name,
                    beam_size=1,
                    vad_filter=True,
                    language="en"
                )
                text = "".join([s.text for s in segments]).strip().lower()
                detected = "jarvis" in text
                return jsonify({"detected": detected})
            except:
                return jsonify({"detected": False, "error": str(e)}), 500

    except Exception as e:
        print(f"Error checking wake word: {str(e)}")
        return jsonify({"detected": False, "error": str(e)}), 500

@app.route('/api/speech', methods=['POST'])
def process_speech():
    """Process audio file and return transcription and response"""
    temp_audio = None
    temp_wav = None
    try:
        if 'audio' not in request.files:
            return jsonify({"error": "No audio file provided"}), 400
        
        audio_file = request.files['audio']
        if audio_file.filename == '':
            return jsonify({"error": "Empty audio file"}), 400

        # Save uploaded file temporarily (preserve original format)
        filename = audio_file.filename.lower()
        if filename.endswith('.wav'):
            suffix = '.wav'
        elif filename.endswith('.webm'):
            suffix = '.webm'
        elif filename.endswith('.mp3'):
            suffix = '.mp3'
        else:
            suffix = '.wav'  # default
        
        temp_audio = tempfile.NamedTemporaryFile(suffix=suffix, delete=False)
        audio_file.save(temp_audio.name)
        temp_audio.close()

        # Convert to WAV if needed (Whisper works best with WAV)
        if not suffix.endswith('.wav'):
            try:
                # Use ffmpeg to convert to WAV
                temp_wav = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
                temp_wav.close()
                subprocess.run(['ffmpeg', '-i', temp_audio.name, '-y', temp_wav.name],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
                audio_path = temp_wav.name
            except (subprocess.CalledProcessError, FileNotFoundError) as e:
                print(f"Error converting audio (ffmpeg not found?): {e}")
                # Try soundfile as fallback (works for some formats)
                try:
                    audio, samplerate = sf.read(temp_audio.name)
                    temp_wav = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
                    temp_wav.close()
                    sf.write(temp_wav.name, audio, samplerate)
                    audio_path = temp_wav.name
                except Exception as e2:
                    print(f"Error with soundfile fallback: {e2}")
                    audio_path = temp_audio.name
        else:
            audio_path = temp_audio.name

        # Initialize Whisper model if needed
        model = init_whisper()

        # Transcribe (optimized for CPU speed - maximum performance settings)
        print("Transcribing...")
        segments, info = model.transcribe(
            audio_path,
            beam_size=1,
            vad_filter=True,
            language="en",
            condition_on_previous_text=False,  # Faster processing
            temperature=0.0,  # Deterministic, faster
            best_of=1,  # Single pass for speed
            patience=0.5,  # Lower patience for faster decoding
            compression_ratio_threshold=2.4,  # Skip compression checks for speed
            log_prob_threshold=-1.0,  # Lower threshold for faster processing
            no_speech_threshold=0.6,  # Higher threshold to skip silence faster
            word_timestamps=False  # Disable word timestamps for speed
        )
        text = "".join([s.text for s in segments]).strip()

        # Clean up temp files
        if temp_audio and os.path.exists(temp_audio.name):
            os.unlink(temp_audio.name)
        if temp_wav and os.path.exists(temp_wav.name):
            os.unlink(temp_wav.name)

        if not text:
            return jsonify({
                "transcript": "",
                "reply": "No speech detected. Please try again.",
                "error": None
            })

        print("You:", text)

        # Tool handling or LLM response (tools are faster, check first)
        tool = handle_tools(text)
        if tool:
            reply = tool
        else:
            # Direct call (threading overhead not needed for single request)
            reply = llm_reply(text)

        print("Assistant:", reply)

        # Return response (we'll handle TTS on frontend or via separate endpoint if needed)
        return jsonify({
            "transcript": text,
            "reply": reply,
            "error": None
        })

    except Exception as e:
        print(f"Error processing speech: {str(e)}")
        # Clean up on error
        if temp_audio and os.path.exists(temp_audio.name):
            try:
                os.unlink(temp_audio.name)
            except:
                pass
        if temp_wav and os.path.exists(temp_wav.name):
            try:
                os.unlink(temp_wav.name)
            except:
                pass
        return jsonify({
            "transcript": "",
            "reply": "",
            "error": str(e)
        }), 500

@app.route('/api/tts', methods=['POST'])
def text_to_speech():
    """Convert text to speech and return audio file"""
    try:
        data = request.get_json()
        text = data.get('text', '')
        
        if not text:
            return jsonify({"error": "No text provided"}), 400

        # Limit text length for faster TTS generation
        if len(text) > 500:
            text = text[:500] + "..."

        # Generate speech (optimized: use async properly)
        voice = pick_voice("en")
        outfile = tempfile.NamedTemporaryFile(suffix=".mp3", delete=False, delete_on_close=False)
        outfile.close()
        
        # Run async function with timeout
        try:
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            loop.run_until_complete(edge_tts.Communicate(text, voice).save(outfile.name))
            loop.close()
        except Exception as e:
            print(f"Error in async TTS: {e}")
            # Fallback: try with default event loop
            asyncio.run(edge_tts.Communicate(text, voice).save(outfile.name))
        
        # Read the file and return it
        with open(outfile.name, 'rb') as f:
            audio_data = f.read()
        
        os.unlink(outfile.name)
        
        from flask import Response
        return Response(audio_data, mimetype='audio/mpeg')
        
    except Exception as e:
        print(f"Error in TTS: {str(e)}")
        return jsonify({"error": str(e)}), 500

if __name__ == '__main__':
    # Initialize Whisper on startup
    init_whisper()
    print("Starting Flask server on http://localhost:5000")
    app.run(host='0.0.0.0', port=5000, debug=True)

