# Shelf Scout (free edition)

**Live app:** https://kholsted.github.io/shelf-scout/

Film the shelves at a used bookstore and find the books you'll probably like, ranked against your Goodreads ratings.
It costs nothing to run and uses no AI:

- **Spine reading:** PaddleOCR models run in your browser with ONNX Runtime Web (Tesseract.js as a backup on phones that can't run them). Your photos never leave your device.
- **Live scan:** tap **Scan a shelf** and point the camera along a shelf and spines are logged as you go. Check and fix the list, then search it all at once.
- **Barcode scanning:** the ZXing reader runs in your browser and reads the ISBN barcode (or a QR code with an ISBN) through your camera.
- **Light and dark:** the page follows your phone's light or dark setting.
- **Reading:** a Read tab opens your own EPUB books with epub.js and JSZip. Books are saved on your device (IndexedDB) and never uploaded.
- **Word check:** an English word list from wordfreq, used to split run-together words ("THEFINISHER") before searching.
- **Book searches:** Google Books first when it will answer without a key, otherwise Open Library (openlibrary.org). Book details, covers and subjects come from Open Library. Neither needs an account.
- **Matching:** your Goodreads star ratings and favourites, by the authors and subjects of books you loved or disliked.

Licences for the bundled files are in `models/` and `vendor/` (PaddleOCR: Apache-2.0, ONNX Runtime: MIT, ZXing: Apache-2.0, epub.js: BSD-2-Clause, JSZip: MIT, wordfreq data: CC BY-SA 4.0).

## Files

- `index.html`: the page
- `style.css`: the look
- `app.js`: everything the app does
- `paddle.js`, `models/`, `vendor/`: the spine reader and the word list

These are the whole app. It needs no server code and no build step, so any free static hosting works.

## Host it free on GitHub Pages (recommended)

1. Make a free account at github.com.
2. Create a new **public** repository, for example `shelf-scout`.
3. Choose **Add file → Upload files** and drag in `index.html`, `style.css` and `app.js`. Press **Commit changes**.
4. Go to **Settings → Pages**. Under "Build and deployment", set Source to **Deploy from a branch**, Branch to **main** and the folder to **/ (root)**, then press **Save**.
5. After a minute or two, the address shows at the top of that page, like `https://YOUR-NAME.github.io/shelf-scout/`.
6. Open it on your phone and add it to your home screen (Safari: Share → Add to Home Screen; Chrome: ⋮ → Add to Home screen).

## Or: Netlify Drop (no GitHub needed)

Go to https://app.netlify.com/drop, sign up free, and drag this folder onto the page. It gives you an address right away.

## Tips for good results

- **Photos beat video.** Take photos of one shelf section at a time, close enough that spine titles are big and sharp.
- **Use the Goodreads .csv export.** Screenshots can't show your star ratings, and ratings drive the matching.
- **Type in anything it misses.** If you can see a title it didn't catch, type it under **Other ways to add books**.
- **The first scan is slower.** It downloads the text reader once, about 10 MB. Later scans start right away.
