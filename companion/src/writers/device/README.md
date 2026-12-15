# Device writing

`sampleWriter` and `createOllamaWriter(options)` implement F2 FreshWriter and carry a UI `choice`. The scripted preview has no transport and recalls paint from the first supplied user line. Its history is transient and owned by the host.

Supply an exact installed `model`, that model's `availability` and D2's fixed loopback `transport`. The ID defaults to the processing destination ID. Supply distinct IDs per model. The device adapter requires ready status, declared device processing and explicit offline support. Reject remote metadata at inventory time and pass any `remote_host` or `remote_model` metadata through to block dispatch. Check current grants in C2 before invoking the adapter. A loopback URL cannot certify offline processing, since [Ollama also supports cloud models](https://docs.ollama.com/cloud).

The adapter makes one [non-streaming chat request](https://docs.ollama.com/api/chat) and bounds response reads at 1 MiB. The default budget counts UTF-8 bytes of the ordered messages with a 512-unit reserve out of 4096. Supply a model-specific budget where available. A real device check still needs to verify the selected model, context limit, processing location and offline behavior.

| Synthetic test input | Outbound calls | Observed |
| --- | ---: | --- |
| Scripted color and follow-up | 0 | Green recalled |
| Cloud, unknown, absent or denied | 0 | Unsent |
| Two earlier pairs and a new line | 1 | system, user, assistant, user, assistant, user. Exact Unicode reply |
| Redirect, empty, malformed or incomplete | 1 each | Typed failure without substitution |
| Stop while waiting | 1 | Canceled, delivery uncertain, late text ignored |
| Clock reaches 200 ms test limit | 1 | Timeout, delivery uncertain |

Replay with `npm run test:area -- src/writers/device`. The normal deadline is 120 seconds. No automatic retries, model acquisition or profile access occur here.
