# Voice Assistant - Frontend & Backend

A voice assistant application with a React frontend and Flask backend.

## Setup Instructions

### Backend Setup

1. Navigate to the backend directory:
```bash
cd backend
```

2. Create and activate a virtual environment (if not already done):
```bash
python -m venv myenv
source myenv/bin/activate  # On Linux/Mac
# OR
myenv\Scripts\activate  # On Windows
```

3. Install dependencies:
```bash
pip install -r requirements.txt
```

**Note**: For MP3 audio support (TTS), you may need `ffmpeg` installed:
```bash
# On Arch Linux
sudo pacman -S ffmpeg

# On Ubuntu/Debian
sudo apt install ffmpeg

# On macOS
brew install ffmpeg
```

4. Make sure you have:
   - Ollama installed and running
   - A lightweight model installed (see MODEL_SETUP.md for details):
     ```bash
     ollama pull llama3.2:1b  # Recommended for CPU
     # OR
     ollama pull tinyllama     # Smallest option
     ```
   - Porcupine access key (already in code, but you may need to update it)
   - Microphone access permissions
   
   **Note**: The backend is optimized for CPU-only operation using lightweight models.

5. Start the backend server:
```bash
python server.py
```

The backend will run on `http://localhost:5000`

### Frontend Setup

1. Navigate to the frontend directory:
```bash
cd frontend
```

2. Install dependencies:
```bash
npm install
```

3. Start the development server:
```bash
npm run dev
```

The frontend will run on `http://localhost:5173` (or another port if 5173 is busy)

## Usage

1. Make sure the backend is running first
2. Start the frontend
3. Open your browser to the frontend URL
4. Click "Start Recording" to begin recording your voice
5. Speak your command/question
6. Click "Stop Recording" when done
7. The assistant will process your audio and respond

## API Endpoints

- `GET /api/status` - Get the current status of the assistant
- `POST /api/speech` - Send audio file for transcription and processing
- `POST /api/tts` - Convert text to speech (returns audio file)

## Features

- Voice recording with waveform visualization
- Speech-to-text using Whisper
- LLM responses using Ollama
- Text-to-speech using Edge TTS
- Weather, time, and news queries
- Beautiful hologram-themed UI

## Troubleshooting

- If microphone access is denied, check browser permissions
- Make sure Ollama is running: `ollama serve`
- Make sure the backend is running before starting the frontend
- Check browser console for any errors

