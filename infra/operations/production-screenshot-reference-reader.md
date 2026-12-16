# Production screenshot reference reader

The Telegram bot extracts one 10- or 11-character transaction reference from a TeleBirr or CBE
Birr image using DigitalOcean Serverless Inference (`glm-5.3-flash` primary,
`nemotron-3.5-super-vl` backup). The signed incoming
receiver-phone SMS remains the payment authority. This feature never treats an image as proof of
amount, recipient, or a completed payment. PDF extraction remains local.

The production Compose contract enables this reader and mounts one model access key only into the
bot. The guarded production workflow requires the GitHub Actions secret
`PRODUCTION_SCREENSHOT_MODEL_ACCESS_KEY`, validates its shape, transfers it with the sealed release,
and installs it as a mode-`0400` secret owned by the bot runtime. The key must permit only the two
models above; changing their order does not require a new key when both are already permitted. Do
not put the key in Git, workflow inputs, chat, logs, or a Compose environment value.

After exact merged-main CI passes, recheck the current production financial profile and guarded
release gates. Deploy the same profile through the `Production application runtime` workflow. Do
not make a real payment as a test. Monitor only masked model outcomes, token counts and duration,
bot health, and DigitalOcean charges. If extraction fails, ask the user to type the reference;
never credit from an image without the signed SMS match. Rollback uses the previous bot release
through the guarded helper if health or candidate-reading behavior regresses.
