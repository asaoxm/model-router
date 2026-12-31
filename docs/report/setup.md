# Set up ModelRouter on one computer

For Linux or Ubuntu in WSL2. About 10 minutes plus downloads. A graphics card with 8 GB is enough; without one, the prompt help is slow.

1. **Install** Node.js 22 or newer, pnpm and [Ollama](https://ollama.com).
2. **Get the project.**

   ```bash
   git clone https://github.com/asaoxm/model-router.git
   ```

   ```bash
   cd model-router && pnpm install --frozen-lockfile && cp .env.example .env.local
   ```

3. **Get the local models**, about 9 GB together. The first writes and checks prompts, the second looks for missing details.

   ```bash
   ollama pull qwen3.5:2b
   ```

   ```bash
   ollama pull qwen3.5:4b-q4_K_M
   ```

   Then add [our own prompt model](https://huggingface.co/asaoxm/router-prompt-4b-v1-GGUF) (2.7 GB). The app finds it by its name.

   ```bash
   mkdir -p ~/router-prompt && cd ~/router-prompt && curl -L --fail --remote-name-all https://huggingface.co/asaoxm/router-prompt-4b-v1-GGUF/resolve/main/{Modelfile,SHA256SUMS,router-prompt-4b-v1-Q4_K_M.gguf}
   ```

   ```bash
   sha256sum -c SHA256SUMS && ollama create router-prompt:4b-v1 -f Modelfile
   ```

   ```bash
   cd -
   ```

   The app works without it, but then it [rarely asks about everyday requests](../publishing.md#what-a-new-user-gets-without-our-model).
4. **Build and start.**

   ```bash
   pnpm build
   ```

   ```bash
   pnpm start --hostname 127.0.0.1
   ```

5. **Open** <http://127.0.0.1:3000/dashboard>. Suggestions, prompt help and the model list work without any key. To send prompts to a cloud model, add its key under Settings → Providers.

**If something is wrong**

| You see | Do this |
|---|---|
| "A basic edit is shown" | Ollama is not running, or a model is missing. Check with `ollama list` |
| The first prompt takes about a minute | Normal: the models are loading. Later ones take 2 to 10 seconds |
| No new models appear | Models → New models → **Check now**. It needs the internet |

To share it with others, see [friends](../friends.md). Everything else is in the [local runbook](../run-local.md).
