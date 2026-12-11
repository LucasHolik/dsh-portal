# Bugs

## Open

### B-001. A NUL byte in an IPv6 zone fails activation with a Node error instead of a ConfigError

**Description**: `resolveConfig` accepts an IPv6 zone containing a NUL byte. `server.listen` then throws `ERR_INVALID_ARG_VALUE`, so activation fails with a Node error that does not name the configuration field. Earlier listeners are still closed by the transactional teardown.

**Steps to reproduce**: configure `{ address: "fe80::1%\u0000", port: 3088 }` and activate the plugin.

**Severity**: low

**Location**: `src/config.js`, zone validation in `resolveAddress`

**Status**: open (found in the Part 1 review; no runtime impact unless the configuration contains a literal NUL)

## Fixed

None yet.
