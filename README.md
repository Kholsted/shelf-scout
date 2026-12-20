# Shelf Scout (free edition)

**Live app:** https://kholsted.github.io/shelf-scout/

Film the shelves at a used bookstore and find the books you'll probably like, ranked against your Goodreads ratings.
It costs nothing to run and uses no AI:

- **Spine reading:** Tesseract.js, which runs inside your browser. Your video never leaves your device.
- **Book details, covers and subjects:** Open Library (openlibrary.org), free and needs no account.
- **Matching:** your Goodreads star ratings, by the authors and subjects of books you loved or disliked.

## Files

- `index.html`: the page
- `style.css`: the look
- `app.js`: everything the app does

These three files are the whole app. It needs no server code and no build step, so any free static hosting works.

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
- **Type in anything it misses.** If you can see a title it didn't catch, use the "Spotted one it missed?" box.
- **The first scan is slower.** It downloads the text reader once, about 10 MB. Later scans start right away.
