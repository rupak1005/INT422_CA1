import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Mic, MicOff, Sparkles, Zap, Activity, Loader2 } from "lucide-react";
import axios from "axios";
import WaveAnimation from "./components/WaveAnimation";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

type AssistantState = "idle" | "listening" | "transcribing" | "generating_response" | "converting_tts" | "speaking";

interface Status {
  model?: string;
  wake_word?: string;
  status?: string;
  whisper_model?: string;
}

const VoiceAssistant = () => {
  const [state, setState] = useState<AssistantState>("idle");
  const [isRecording, setIsRecording] = useState(false);
  const [isListening, setIsListening] = useState(true); // Continuous wake word listening
  const [message, setMessage] = useState("");
  const [reply, setReply] = useState("");
  const [status, setStatus] = useState<Status>({});
  const [loadingMessage, setLoadingMessage] = useState("");

  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const wakeWordListenerRef = useRef<MediaRecorder | null>(null);
  const wakeWordStreamRef = useRef<MediaStream | null>(null);
  const wakeWordIntervalRef = useRef<number | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    fetchStatus();
    const interval = setInterval(fetchStatus, 5000);
    return () => clearInterval(interval);
  }, []);

  // Continuous wake word detection
  useEffect(() => {
    if (isListening && !isRecording) {
      startWakeWordDetection();
    } else {
      stopWakeWordDetection();
    }
    return () => {
      stopWakeWordDetection();
    };
  }, [isListening, isRecording]);

  async function startWakeWordDetection() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      wakeWordStreamRef.current = stream;
      
      // Create a recorder for wake word detection (short chunks)
      const wakeWordRecorder = new MediaRecorder(stream, {
        mimeType: 'audio/webm;codecs=opus'
      });
      wakeWordListenerRef.current = wakeWordRecorder;
      
      const wakeWordChunks: Blob[] = [];
      let isProcessing = false;
      
      wakeWordRecorder.ondataavailable = async (event) => {
        if (event.data.size > 0 && !isProcessing) {
          wakeWordChunks.push(event.data);
        }
      };

      // Check for wake word every 3 seconds (reduced frequency for better performance)
      wakeWordRecorder.start(3000); // Collect data every 3 seconds
      
      wakeWordIntervalRef.current = window.setInterval(async () => {
        if (wakeWordRecorder.state === 'recording' && wakeWordChunks.length > 0 && !isProcessing) {
          isProcessing = true;
          const audioBlob = new Blob([...wakeWordChunks], { type: 'audio/webm' });
          wakeWordChunks.length = 0; // Clear chunks
          
          try {
            // Skip conversion if blob is too small (likely silence)
            if (audioBlob.size < 1000) {
              isProcessing = false;
              return;
            }
            
            const formData = new FormData();
            const wavBlob = await convertToWav(audioBlob);
            formData.append('audio', wavBlob, 'wake-word-check.wav');
            
            const response = await axios.post('/api/wake-word', formData, {
              headers: {
                'Content-Type': 'multipart/form-data',
              },
              timeout: 2000, // 2 second timeout for wake word check
            });
            
            if (response.data.detected) {
              console.log('Wake word detected! Starting recording...');
              const currentStream = wakeWordStreamRef.current;
              stopWakeWordDetection();
              // Use the same stream for recording
              if (currentStream) {
                mediaStreamRef.current = currentStream;
                startRecordingWithStream(currentStream);
              }
            }
          } catch (error) {
            // Silently handle errors to avoid console spam
            if (error instanceof Error && !error.message.includes('timeout')) {
              console.error('Error checking wake word:', error);
            }
          } finally {
            isProcessing = false;
          }
        }
      }, 3000); // Check every 3 seconds instead of 2
      
    } catch (error) {
      console.error('Error starting wake word detection:', error);
      setIsListening(false);
    }
  }

  function stopWakeWordDetection() {
    if (wakeWordIntervalRef.current !== null) {
      clearInterval(wakeWordIntervalRef.current);
      wakeWordIntervalRef.current = null;
    }
    if (wakeWordListenerRef.current) {
      if (wakeWordListenerRef.current.state === 'recording') {
        wakeWordListenerRef.current.stop();
      }
      wakeWordListenerRef.current = null;
    }
    // Stop all tracks from the wake word stream
    if (wakeWordStreamRef.current) {
      wakeWordStreamRef.current.getTracks().forEach(track => track.stop());
      wakeWordStreamRef.current = null;
    }
  }

  async function startRecordingWithStream(stream: MediaStream) {
    const mediaRecorder = new MediaRecorder(stream, {
      mimeType: 'audio/webm;codecs=opus'
    });
    mediaRecorderRef.current = mediaRecorder;
    audioChunksRef.current = [];

    mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        audioChunksRef.current.push(event.data);
      }
    };

    mediaRecorder.onstop = async () => {
      const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
      await sendAudioToBackend(audioBlob);
      
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach(track => track.stop());
        mediaStreamRef.current = null;
      }
      
      // Resume wake word detection after recording
      if (isListening) {
        setTimeout(() => startWakeWordDetection(), 1000);
      }
    };

    setIsRecording(true);
    setState("listening");
    mediaRecorder.start();
  }

  async function fetchStatus() {
    try {
      const response = await axios.get('/api/status');
      setStatus(response.data);
    } catch (e) {
      console.error('Error fetching status:', e);
    }
  }

  async function startRecording() {
    try {
      stopWakeWordDetection(); // Stop wake word detection when manually starting
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      await startRecordingWithStream(stream);
    } catch (error) {
      console.error('Error accessing microphone:', error);
      alert('Could not access microphone. Please check permissions.');
      setState("idle");
      setIsRecording(false);
    }
  }

  function stopRecording() {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      setState("idle");
      // Resume wake word detection after a short delay
      if (isListening) {
        setTimeout(() => startWakeWordDetection(), 1000);
      }
    }
  }

  async function sendAudioToBackend(audioBlob: Blob) {
    try {
      // Step 1: Converting audio
      setState("transcribing");
      setLoadingMessage("Converting audio format...");
      
      const formData = new FormData();
      const wavBlob = await convertToWav(audioBlob);
      formData.append('audio', wavBlob, 'recording.wav');

      // Step 2: Transcribing
      setLoadingMessage("Transcribing your speech...");
      
      const response = await axios.post('/api/speech', formData, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
        timeout: 30000, // 30 second timeout for speech processing
      });

      // Step 3: Show transcript
      if (response.data.transcript) {
        setMessage(response.data.transcript);
        setState("generating_response");
        setLoadingMessage("Generating response...");
      }
      
      // Step 4: Generate and show reply
      if (response.data.reply) {
        setReply(response.data.reply);
        setState("converting_tts");
        setLoadingMessage("Converting to speech...");
        await playTTS(response.data.reply);
        setState("idle");
        setLoadingMessage("");
      } else {
        setState("idle");
        setLoadingMessage("");
      }
    } catch (error) {
      console.error('Error sending audio:', error);
      setReply('Error processing audio. Please try again.');
      setState("idle");
      setLoadingMessage("");
    }
  }

  // Cache AudioContext for better performance
  function getAudioContext(): AudioContext {
    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContext({ sampleRate: 16000 }); // Use 16kHz for faster processing
    }
    return audioContextRef.current;
  }

  async function convertToWav(audioBlob: Blob): Promise<Blob> {
    const arrayBuffer = await audioBlob.arrayBuffer();
    const audioContext = getAudioContext();
    const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
    
    // Downsample to 16kHz if needed for faster processing
    let processedBuffer = audioBuffer;
    if (audioBuffer.sampleRate !== 16000) {
      const targetSampleRate = 16000;
      const ratio = targetSampleRate / audioBuffer.sampleRate;
      const newLength = Math.round(audioBuffer.length * ratio);
      const newBuffer = audioContext.createBuffer(
        audioBuffer.numberOfChannels,
        newLength,
        targetSampleRate
      );
      
      for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
        const inputData = audioBuffer.getChannelData(channel);
        const outputData = newBuffer.getChannelData(channel);
        for (let i = 0; i < newLength; i++) {
          const index = Math.round(i / ratio);
          outputData[i] = inputData[Math.min(index, inputData.length - 1)];
        }
      }
      processedBuffer = newBuffer;
    }
    
    const wav = audioBufferToWav(processedBuffer);
    return new Blob([wav], { type: 'audio/wav' });
  }

  function audioBufferToWav(buffer: AudioBuffer): ArrayBuffer {
    const length = buffer.length;
    const numberOfChannels = buffer.numberOfChannels;
    const sampleRate = buffer.sampleRate;
    const bytesPerSample = 2;
    const blockAlign = numberOfChannels * bytesPerSample;
    const byteRate = sampleRate * blockAlign;
    const dataSize = length * blockAlign;
    const bufferSize = 44 + dataSize;
    
    const arrayBuffer = new ArrayBuffer(bufferSize);
    const view = new DataView(arrayBuffer);
    
    const writeString = (offset: number, string: string) => {
      for (let i = 0; i < string.length; i++) {
        view.setUint8(offset + i, string.charCodeAt(i));
      }
    };
    
    writeString(0, 'RIFF');
    view.setUint32(4, bufferSize - 8, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numberOfChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, dataSize, true);
    
    let offset = 44;
    for (let i = 0; i < length; i++) {
      for (let channel = 0; channel < numberOfChannels; channel++) {
        const sample = Math.max(-1, Math.min(1, buffer.getChannelData(channel)[i]));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7FFF, true);
        offset += 2;
      }
    }
    
    return arrayBuffer;
  }

  async function playTTS(text: string) {
    try {
      const response = await axios.post('/api/tts', { text }, { responseType: 'blob' });
      const audioUrl = URL.createObjectURL(response.data);
      const audio = new Audio(audioUrl);
      await audio.play();
      audio.onended = () => URL.revokeObjectURL(audioUrl);
    } catch (error) {
      console.error('Error playing TTS:', error);
    }
  }

  const toggleRecording = () => {
    if (!isRecording) {
      startRecording();
    } else {
      stopRecording();
    }
  };

  const handleRefresh = () => {
    fetchStatus();
    setState("idle");
    setIsRecording(false);
  };

  const handleClear = () => {
    setMessage("");
    setReply("");
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-black via-slate-950 to-black relative overflow-hidden">
      {/* Animated background gradient - darker */}
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_50%,rgba(120,119,198,0.05),transparent_50%)]" />
      <motion.div
        className="absolute inset-0 bg-[radial-gradient(circle_at_20%_80%,rgba(120,119,198,0.08),transparent_50%)]"
        animate={{
          scale: [1, 1.2, 1],
          opacity: [0.3, 0.5, 0.3],
        }}
        transition={{
          duration: 8,
          repeat: Infinity,
          ease: "easeInOut",
        }}
      />

      {/* Grid pattern overlay - darker */}
      <div className="absolute inset-0 bg-[linear-gradient(rgba(255,255,255,0.01)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.01)_1px,transparent_1px)] bg-[size:4rem_4rem] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_0%,#000_70%,transparent_110%)]" />

      <div className="relative z-10 min-h-screen flex items-center justify-center p-4 lg:p-8">
        <div className="w-full max-w-7xl grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-16 items-center">
          {/* Left side - Wave Animation */}
          <div className="relative flex items-center justify-center min-h-[400px] lg:min-h-[700px]">
            {/* Glowing orb background - darker */}
            <motion.div
              className="absolute inset-0 flex items-center justify-center"
              animate={{
                scale: isRecording ? [1, 1.1, 1] : 1,
              }}
              transition={{
                duration: 2,
                repeat: isRecording ? Infinity : 0,
                ease: "easeInOut",
              }}
            >
              <div className="w-96 h-96 bg-gradient-to-br from-cyan-500/10 via-purple-500/10 to-pink-500/10 rounded-full blur-3xl" />
            </motion.div>
            
            <div className="relative w-full h-full flex items-center justify-center">
              <AnimatePresence mode="wait">
                {isRecording ? (
                  <motion.div
                    key="wave"
                    initial={{ opacity: 0, scale: 0.8, rotate: -10 }}
                    animate={{ opacity: 1, scale: 1, rotate: 0 }}
                    exit={{ opacity: 0, scale: 0.8, rotate: 10 }}
                    transition={{ duration: 0.5, type: "spring" }}
                    className="w-full flex items-center justify-center"
                  >
                    <div className="backdrop-blur-xl bg-white/5 rounded-3xl p-8 border border-white/10 shadow-2xl">
                      <WaveAnimation state={
                        state === "transcribing" || state === "generating_response" || state === "converting_tts" 
                          ? "processing" 
                          : state === "speaking" 
                          ? "speaking" 
                          : state === "listening"
                          ? "listening"
                          : "idle"
                      } />
                    </div>
                  </motion.div>
                ) : (
                  <motion.div
                    key="glow"
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    transition={{ duration: 0.4 }}
                    className="relative"
                  >
                    <motion.div
                      className="relative w-80 h-80 lg:w-96 lg:h-96 rounded-full bg-gradient-to-br from-cyan-500/15 via-purple-500/20 to-pink-500/15 backdrop-blur-xl border border-white/10 shadow-2xl flex items-center justify-center"
                      animate={{
                        boxShadow: [
                          "0 0 60px rgba(6,182,212,0.2), 0 0 120px rgba(124,58,237,0.15)",
                          "0 0 80px rgba(6,182,212,0.3), 0 0 160px rgba(124,58,237,0.2)",
                          "0 0 60px rgba(6,182,212,0.2), 0 0 120px rgba(124,58,237,0.15)",
                        ],
                      }}
                      transition={{
                        duration: 3,
                        repeat: Infinity,
                        ease: "easeInOut",
                      }}
                    >
                      <motion.div
                        animate={{
                          scale: [1, 1.05, 1],
                        }}
                        transition={{
                          duration: 2,
                          repeat: Infinity,
                          ease: "easeInOut",
                        }}
                      >
                        <Mic className="w-40 h-40 lg:w-48 lg:h-48 text-white drop-shadow-2xl" />
                      </motion.div>
                      {/* Rotating ring - darker */}
                      <motion.div
                        className="absolute inset-0 rounded-full border-2 border-cyan-500/20"
                        animate={{ rotate: 360 }}
                        transition={{
                          duration: 20,
                          repeat: Infinity,
                          ease: "linear",
                        }}
                      />
                    </motion.div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* Right side - Control Panel */}
          <div className="space-y-6">
            {/* System Status */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1 }}
              className="backdrop-blur-xl bg-black/40 rounded-3xl p-6 border border-white/5 shadow-2xl space-y-4"
            >
              <div className="flex items-center gap-2 mb-4">
                <Activity className="w-5 h-5 text-cyan-400" />
                <h3 className="text-lg font-semibold text-white">System Status</h3>
              </div>
              <div className="space-y-3">
                <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/5">
                  <span className="text-sm text-gray-400">Listening</span>
                  <div className="flex items-center gap-2">
                    {state === "listening" ? (
                      <motion.div
                        className="w-2 h-2 rounded-full bg-green-400"
                        animate={{ scale: [1, 1.2, 1], opacity: [1, 0.7, 1] }}
                        transition={{ duration: 1, repeat: Infinity }}
                      />
                    ) : (
                      <div className="w-2 h-2 rounded-full bg-gray-500" />
                    )}
                    <span className="text-sm font-mono text-white">{state === "listening" ? "true" : "false"}</span>
                  </div>
                </div>
                <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/5">
                  <span className="text-sm text-gray-400">Recording</span>
                  <div className="flex items-center gap-2">
                    {isRecording ? (
                      <motion.div
                        className="w-2 h-2 rounded-full bg-red-400"
                        animate={{ scale: [1, 1.2, 1], opacity: [1, 0.7, 1] }}
                        transition={{ duration: 1, repeat: Infinity }}
                      />
                    ) : (
                      <div className="w-2 h-2 rounded-full bg-gray-500" />
                    )}
                    <span className="text-sm font-mono text-white">{isRecording ? "true" : "false"}</span>
          </div>
        </div>
                <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/5">
                  <span className="text-sm text-gray-400">Model</span>
                  <span className="text-sm font-mono text-cyan-400">{status.model || "–"}</span>
                </div>
                <div className="flex items-center justify-between p-3 rounded-xl bg-black/30 border border-white/5">
                  <span className="text-sm text-gray-400">Wake Word</span>
                  <span className="text-sm font-mono text-purple-400">{status.wake_word || "jarvis"}</span>
            </div>
          </div>
            </motion.div>

            {/* Voice Control */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.2 }}
              className="space-y-3"
            >
              <div className="flex items-center gap-2">
                <Zap className="w-5 h-5 text-purple-400" />
                <h3 className="text-lg font-semibold text-white">Voice Control</h3>
              </div>
              <motion.div
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
              >
                <Button
                  onClick={toggleRecording}
                  className={`w-full h-16 text-lg font-bold transition-all duration-300 ${
                    isRecording 
                      ? "bg-gradient-to-r from-red-800 to-red-900 hover:from-red-900 hover:to-red-950 text-white shadow-lg shadow-red-500/50" 
                      : "bg-gradient-to-r from-cyan-700 via-purple-700 to-pink-700 hover:from-cyan-600 hover:via-purple-600 hover:to-pink-600 text-white shadow-lg shadow-purple-500/50"
                  }`}
                  size="lg"
                >
                  {isRecording ? (
                    <>
                      <MicOff className="w-6 h-6 mr-2" />
                      Stop Recording
                    </>
                  ) : (
                    <>
                      <Mic className="w-6 h-6 mr-2" />
                      Start Recording
                    </>
                  )}
                </Button>
              </motion.div>
            </motion.div>

            {/* Quick Actions */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.3 }}
              className="space-y-3"
            >
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-cyan-400" />
                <h3 className="text-lg font-semibold text-white">Quick Actions</h3>
              </div>
              <div className="flex gap-3">
                <motion.div whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} className="flex-1">
                  <Button
                    onClick={handleRefresh}
                    variant="outline"
                    className="w-full backdrop-blur-xl bg-black/40 border-white/10 hover:bg-black/60 text-white"
                  >
                    Refresh
                  </Button>
                </motion.div>
                <motion.div whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} className="flex-1">
                  <Button
                    onClick={handleClear}
                    variant="outline"
                    className="w-full backdrop-blur-xl bg-black/40 border-white/10 hover:bg-black/60 text-white"
              >
                Clear
                  </Button>
                </motion.div>
            </div>
            </motion.div>

            {/* Loading Indicator */}
            <AnimatePresence>
              {loadingMessage && (
                <motion.div
                  initial={{ opacity: 0, y: 20, height: 0 }}
                  animate={{ opacity: 1, y: 0, height: "auto" }}
                  exit={{ opacity: 0, y: -20, height: 0 }}
                  transition={{ duration: 0.3 }}
                  className="space-y-3 overflow-hidden"
                >
                  <div className="backdrop-blur-xl bg-gradient-to-br from-cyan-500/10 to-purple-500/10 rounded-2xl p-4 border border-cyan-500/20">
                    <div className="flex items-center gap-3">
                      <Loader2 className="w-5 h-5 text-cyan-400 animate-spin" />
                      <p className="text-sm text-cyan-300 font-medium">{loadingMessage}</p>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Your Message */}
            <AnimatePresence>
              {(message || state === "transcribing" || state === "generating_response") && (
                <motion.div
                  initial={{ opacity: 0, y: 20, height: 0 }}
                  animate={{ opacity: 1, y: 0, height: "auto" }}
                  exit={{ opacity: 0, y: -20, height: 0 }}
                  transition={{ duration: 0.3 }}
                  className="space-y-3 overflow-hidden"
                >
                  <h3 className="text-lg font-semibold text-white">Your Message</h3>
                  <div className="backdrop-blur-xl bg-black/40 rounded-2xl p-4 border border-white/5">
                    {message ? (
                      <Textarea
                        value={message}
                        readOnly
                        className="min-h-[100px] bg-transparent border-0 text-white placeholder:text-gray-400 resize-none focus-visible:ring-0"
                      />
                    ) : (
                      <div className="min-h-[100px] flex items-center gap-3 text-gray-400">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Transcribing your speech...</span>
                      </div>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Assistant Reply */}
            <AnimatePresence>
              {(reply || state === "generating_response" || state === "converting_tts") && (
                <motion.div
                  initial={{ opacity: 0, y: 20, height: 0 }}
                  animate={{ opacity: 1, y: 0, height: "auto" }}
                  exit={{ opacity: 0, y: -20, height: 0 }}
                  transition={{ duration: 0.3 }}
                  className="space-y-3 overflow-hidden"
                >
                  <h3 className="text-lg font-semibold text-white">Assistant Reply</h3>
                  <div className="backdrop-blur-xl bg-gradient-to-br from-purple-500/5 to-cyan-500/5 rounded-2xl p-4 border border-white/5">
                    {reply ? (
                      <Textarea
                        value={reply}
                        readOnly
                        className="min-h-[100px] bg-transparent border-0 text-white placeholder:text-gray-400 resize-none focus-visible:ring-0"
                      />
                    ) : (
                      <div className="min-h-[100px] flex items-center gap-3 text-gray-400">
                        <Loader2 className="w-4 h-4 animate-spin text-purple-400" />
                        <span>
                          {state === "generating_response" 
                            ? "Generating response..." 
                            : state === "converting_tts"
                            ? "Converting to speech..."
                            : "Processing..."}
                        </span>
                      </div>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* Enhanced floating particles - darker */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
        {[...Array(30)].map((_, i) => (
          <motion.div
            key={i}
            className="absolute w-1 h-1 bg-cyan-400/20 rounded-full blur-sm"
            initial={{
              x: Math.random() * (typeof window !== 'undefined' ? window.innerWidth : 1920),
              y: Math.random() * (typeof window !== 'undefined' ? window.innerHeight : 1080),
            }}
            animate={{
              y: [null, (Math.random() - 0.5) * 200 + (typeof window !== 'undefined' ? window.innerHeight : 1080)],
              x: [null, (Math.random() - 0.5) * 200 + (typeof window !== 'undefined' ? window.innerWidth : 1920)],
              opacity: [0, 0.5, 0],
            }}
            transition={{
              duration: Math.random() * 15 + 15,
              repeat: Infinity,
              ease: "linear",
              delay: Math.random() * 5,
            }}
          />
        ))}
      </div>
    </div>
  );
};

export default VoiceAssistant;
