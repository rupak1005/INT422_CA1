# Model Setup for CPU-Only Operation

This guide helps you set up lightweight models for CPU-only operation.

## Ollama Models

The backend will try these models in order (smallest to slightly larger):
1. `llama3.2:1b` (recommended - best balance)
2. `tinyllama` (smallest, fastest)
3. `phi3:mini` (alternative small model)

### Install Models

Run these commands to download the models:

```bash
# Recommended: llama3.2:1b (best quality/speed balance)
ollama pull llama3.2:1b

# Or use tinyllama (smallest, fastest)
ollama pull tinyllama

# Or phi3:mini (alternative)
ollama pull phi3:mini
```

### Verify Installation

```bash
ollama list
```

You should see the model you installed.

## Whisper Model

The backend uses `base.en` which is automatically downloaded by faster-whisper on first use.

If you want even faster (but less accurate) transcription, you can change to `tiny.en` in `server.py`:

```python
whisper_model = WhisperModel("tiny.en", device="cpu", compute_type="int8")
```

## Performance Tips

1. **First run is slower** - Models are downloaded and cached on first use
2. **Close other applications** - Free up CPU and RAM
3. **Use shorter audio clips** - Process faster
4. **Monitor CPU usage** - Check with `htop` or Task Manager

## Model Sizes (approximate)

- `llama3.2:1b`: ~1.3 GB
- `tinyllama`: ~637 MB
- `phi3:mini`: ~2.3 GB
- `base.en` (Whisper): ~150 MB
- `tiny.en` (Whisper): ~75 MB

## Troubleshooting

If a model fails to load:
1. Check if Ollama is running: `ollama serve`
2. Verify model is installed: `ollama list`
3. Try pulling the model again: `ollama pull <model-name>`
4. Check available disk space (models need several GB)

