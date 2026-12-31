<!-- Goes into the project README.md after the upload, before "## Documentation". Replace HF_NAME with the Hugging Face account. -->

## Set up prompt help

ModelRouter can improve your prompt and ask when a needed detail is missing. This runs on your own computer with [Ollama](https://ollama.com), for free. It needs about 9 GB of disk space.

1. Start Ollama, then get the two standard models:

   ```bash
   ollama pull qwen3.5:2b
   ```

   ```bash
   ollama pull qwen3.5:4b-q4_K_M
   ```

2. Get [our own prompt model](https://huggingface.co/HF_NAME/router-prompt-4b-v1-GGUF) (2.7 GB). It asks about far more missing details in everyday requests than the standard models: 30 of 32 against 3 of 32 in our test.

   ```bash
   mkdir -p router-prompt && cd router-prompt && curl -L --fail --remote-name-all https://huggingface.co/HF_NAME/router-prompt-4b-v1-GGUF/resolve/main/{Modelfile,SHA256SUMS,router-prompt-4b-v1-Q4_K_M.gguf}
   ```

3. Check the download and install it. Keep the name `router-prompt:4b-v1`, because the app looks for it.

   ```bash
   sha256sum -c SHA256SUMS && ollama create router-prompt:4b-v1 -f Modelfile
   ```

4. Start ModelRouter and open Home. Type "Write a text to my team telling them the new time for Friday's standup." It should ask for the new time. The first question takes about a minute while the models load.

You can delete the `router-prompt` folder afterwards. Ollama keeps its own copy.
