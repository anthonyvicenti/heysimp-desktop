# Cooking together · Whisk and fold

Share [cooking.heymod](cooking.heymod) or edit [module.json](module.json). The example uses invented footage descriptions. Its only observations are the step number and the visible technique. It needs no account or extra knowledge source.

Import the file from Library, install it and choose **Try a replay** in Company mode. After approval, advance through the five readings.

| Reading | What you see | What to expect |
| --- | --- | --- |
| 1 | Step 1, whisking | A quiet first look |
| 2 | Same shot | No repeated comment |
| 3 | Step 2, hands obscured | Ask “Which technique?” and expect uncertainty |
| 4 | Step 2, folding | “They’ve switched to folding — watch that gentle lift!” |
| 5 | Repeated folding shot | No further highlight |

Try correcting the technique to stirring at reading 4. Advance once, then ask “What technique is this?” The correction should still apply. Stop to clear the lesson.

Run `npm run test:area -- examples/cooking` from `companion/`. The tests compare the exported bytes to the draft, check the five decisions and simulate a selected tutorial closing during a question. They use the standard visual reader fields, replay engine and a muted voice driver. No real video, model, screen or microphone is involved.
