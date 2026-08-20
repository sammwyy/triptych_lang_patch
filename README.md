# Triptych Translation Patch

Browser-based translation patcher for **Triptych** (ALcot, 2014 Download Edition, AZSys engine).

**Web Patcher:** https://sammwyy.github.io/triptych_lang_patch/

## Usage

Open the web patcher at https://sammwyy.github.io/triptych_lang_patch/ (or serve this folder locally with `python -m http.server`):

1. Pick a language from the selector.
2. Load your original, unpatched `script.arc` (size `1,189,625` bytes, CRC32 `503af29e`).
3. Click **Apply Patch**, wait for verification to finish, then click **Save script.arc**.
4. Back up your original `script.arc` and replace it in your game folder with the patched file.

## Repository layout

- `index.html` / `app.css` / `app.js` — web interface
- `triptych.js` — AZSys `ARC\x1a` / `ASB\x1a` unpacker, CP932 encoder, bytecode jump relocator, and repacker
- `langs/_base.json` — original `script.arc` fingerprint and text offset table
- `langs/languages.json` — language selector manifest
- `langs/en.json` — English translation
- `assets/` — cover art, logo, dividers, and screenshots

## Adding a language

1. Add a new JSON file under `langs/<code>.json` following the same grouped format as `langs/en.json`:

```json
{
  "kar_c1_000_01.asb": {
    "0x48": "Scene title",
    "0x18f": "Dialogue line"
  }
}
```

Choice entries use arrays of strings in option order. Missing offsets keep the original Japanese line. Text must be representable in CP932 (smart quotes, dashes, and ellipses are normalized automatically).

2. Register the new language in `langs/languages.json`.

## Notes

- Saves created mid-scene on the unpatched Japanese `script.arc` store script offsets and may resume at the wrong spot; start a new game or load from a title/choice screen.
- UI menus and settings live in `system.arc` and `triptych.exe` and are not modified here.

## Credits

- **Author:** Sammwy
- **Twitter:** https://twitter.com/sammwy
- **Source:** https://github.com/sammwyy/triptych_lang_patch
- **Patreon:** https://www.patreon.com/Sammwy
- **GitHub Sponsors:** https://github.com/sponsors/Sammwyy
