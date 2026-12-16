# Screenshot reader failover

The Telegram bot extracts a payment reference candidate from an image. The signed receiver SMS remains the only incoming-payment evidence. A model result never authorizes a claim or a Player credit.

The primary image model is `glm-5.3-flash`. If it is unavailable, the bot tries `nemotron-3.5-super-vl` when `BOT_SCREENSHOT_REFERENCE_BACKUP_MODEL_ENABLED=true`. If both models are unavailable, it uses local OCR. An explicit `unreadable` response from either model stops extraction; local OCR must not override that judgment. PDFs stay local. Each model pauses for one minute after two consecutive unavailable results and then makes one recovery probe.

The production `PRODUCTION_SCREENSHOT_MODEL_ACCESS_KEY` GitHub environment secret must be scoped to these two models before enabling the backup. Verify the models using a synthetic image and inspect redacted model outcome logs after deployment. Never paste a customer receipt, reference, or model key into logs or an issue.

Rollback uses the prior bot image and Compose configuration. The payment authority, one-use claim, execution fence, and financial switches are unchanged by this reader.
