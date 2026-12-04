# HEIC decoder

`heic-to.js` is the unmodified CSP-compatible minified browser build of **heic-to 1.6.7** (`dist/csp/heic-to.min.js`), downloaded from the official npm package. It uses libheif and decodes HEIC/HEIF inside a local browser worker. It is loaded only when native image decoding fails for a HEIC/HEIF image. No CDN or conversion service is used at runtime.

- Package and source: https://github.com/hoppergee/heic-to/tree/78345a3fcdb4a1d70d513fce2646aeff0127f7ba
- Upstream build instructions: https://github.com/hoppergee/heic-to#development-guide
- npm integrity: `sha512-GCPYNl86u6eZ7mr2aa+uQB+PrQOVKSBYfH8esovr8kh2c6EYQSDYIJ6uhXSmM2hPC8PdBVJ/Trn0jnfM9H9gvg==`
- Browser build SHA-256: `e0a515585872c319c601c33551925c9d5fee31746caf0311291ed7e6364c592c`
- License: GNU LGPL version 3 or later; see `HEIC-LICENSE.txt` and `GPL-3.0.txt`.

The module is kept separate and can be replaced with an interface-compatible build. Arcshift's code does not modify the decoder.
