# Demo script, about 7 minutes

**Before you start:** start the app, open Home, and send one prompt so that the models are loaded. The first one took 64 seconds in our test. Do that again if the app was idle for more than 5 minutes. Everything below runs on the laptop, and
only step 4 needs the internet.

| | Do | Say |
|---|---|---|
| **1. The problem** (1 min) | Show Home | "Which model should I use, and is my prompt good enough? New models come out every week." |
| **2. It asks** (2 min) | Type `Write a function that returns some of the numbers in a list.` Press **Get my prompt**. It asks which numbers. Answer `The negative ones.` | "Rewording can't fix this. One question can. In our study, that raised right answers from 12% to 49% on programming tasks." |
| **3. It suggests** (1 min) | Show the three picks. Switch between chat and coding agent | "An agent rereads its work at every step, so the same words cost far more. The picks and prices change." |
| **4. It keeps up** (1 min) | Models → New models → **Check now** | "It reads public lists itself. If a provider's address changes, it waits for me, because my key would go there." |
| **5. For an agent** (1 min) | Home, type `In our Next.js app the login page logs users out after refresh. Find out why and fix it, then add a test.` Show the layout and **Copy** | "It doesn't control the agent. It hands over a clear prompt with a goal, limits and a check." |
| **6. What we learned** (1 min) | Show the two result tables in the [report](README.md) | "Asking beat rewording by 38 to 48 points. A new model can be scored to within about 4 points on day one, but acting on that was no better than waiting." |

## Questions you may get

- **Is this new?** Asking for missing details is known to help. We compared it with rewording that adds nothing, on the same drafts. We found no earlier study that did.
- **Why not always ask?** Needless questions annoy. The app asked needlessly on 3 of 80 complete programming drafts and 2 of 24 ordinary requests.
- **Why not train a model to route?** We tested whether a task's text shows which model it needs. On 423 real coding issues it hardly did.
- **Did real people test it?** Not yet. That is the main gap, and the trial is prepared.
- **How much did it cost?** No paid model calls for these results. Training the prompt model that we use took about two hours on one computer.
- **What did AI do?** Claude wrote most of the code and many test drafts. The pages say where one reader judged something.

**If the local model fails:** the app still shows a basic edit and the three picks. Go on with step 4.
