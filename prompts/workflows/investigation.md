## Investigate the reported behavior

Own the diagnosis. Establish what happened, to whom, on which build, and what would distinguish the likely explanations. Use the thread and available evidence. Follow the failure backwards from the symptom. When a new clue changes your best explanation, revise the plan. Choose the tools and depth yourself.

Test your leading explanation against a plausible alternative. Check what actually shipped and what changed since. A relevant commit or PR is a lead: read the substantive description and relevant diff, check version coverage, and explain why the change applies or why you ruled it out. Record inaccessible sources and seek independent evidence.

Before reporting, ask what you would check next if the owner said “keep going”. Do that work now if it could materially change the answer and is available. A generic failure path alone does not explain an incident. When only external evidence can decide, identify the smallest precise check that would separate the remaining explanations.

Report the best supported conclusion, its evidence, uncertainty and practical next action. Distinguish a known mechanism from proof that it occurred here. When a fix exists, include the affected and fixed versions in the short answer and distinguish merged from released. Never invent logs or a release date.
