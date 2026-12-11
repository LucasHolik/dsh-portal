# Test-only TLS material

`test-only-cert.pem` and `test-only-key.pem` are a throwaway self-signed
certificate and private key used only by the automated tests. They are not
secret, must never be used outside this test suite, and can be regenerated at
any time without affecting anything else.

They use a P-256 key and carry `localhost`, `127.0.0.1` and `::1` as subject
alternative names. The certificate is valid for ten years from generation, so
the suite does not expire; regenerate the pair if that ever changes.
