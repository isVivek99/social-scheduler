# Security

This project handles access tokens for social accounts. Please report a vulnerability privately through GitHub: Security tab, "Report a vulnerability". Do not open a public issue with tokens or exploit details.

Never commit tokens. Store them as Worker secrets (`wrangler secret put`). If a token leaks, revoke it at the provider first.
