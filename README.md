# AniTranslate

Standalone web manga image translator. No Gemini API.

## MVP
- Upload manga pages
- Browser OCR with Tesseract.js
- Translate detected text with free community translation providers
- Edit OCR and translated text
- Preview translated overlays and export PNG

## Run
`npm install && npm run dev`

This is an early MVP. Public translation providers may rate-limit requests. Image cleanup is experimental; review all results.