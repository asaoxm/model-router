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

3. **Get the local models**, about 6 GB together. The first writes and checks prompts, the second looks for missing details.

   ```bash
   ollama pull qwen3.5:2b
   ```

   ```bash
   ollama pull qwen3.5:4b-q4_K_M
   ```

   Our own prompt model is not published. If you have its file, see [how to install it](../prompt-model.md#files-and-use). The app finds it by itself. Without it, the app still
   works, but it rarely asks about everyday requests (3 of 32 missing details, against 30 with our model), and a rewrite is more likely to lose a detail. Questions about programming work as well. See
   [what can be published](../publishing.md).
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
