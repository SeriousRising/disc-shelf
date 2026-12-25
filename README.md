# Disc Shelf

An Android app for keeping track of a Blu-ray collection. Point the phone at the barcode on the back of a case, and it fills in the title, edition, format, cover and film details.

It has no account and no server. The collection is stored on the phone. The look comes from [CD Tracker](https://github.com/SeriousRising/cdtracker-starter).

<p><img src="docs/shelf.png" width="250" alt="Cover grid"> <img src="docs/detail.png" width="250" alt="Disc details"> <img src="docs/find-light.png" width="250" alt="Adding a disc by title, light theme"></p>

## Install

1. Copy the APK to an Android 8 or newer phone that has Google Play.
2. Open it and allow installs from that source when Android asks.
3. Open Disc Shelf and tap **Scan barcode**. On first use, Google Play may need a minute to download the scanner.

The app needs internet to look up a disc. Saved discs and covers work offline.

**Save a backup now and then** under Settings. Uninstalling the app deletes the collection.

## What it does

- Keeps a collection and a wishlist, with search, a format filter, sorting, star ratings and notes.
- Warns when a barcode is already on the shelf.
- **Keep scanning** reopens the scanner after each disc.
- A box set is one disc entry that lists its films.
- An unknown barcode can be named by hand, or saved and named later.
- Removing or editing a disc can be undone.

## Where the details come from

| Source | Used for | Key |
| --- | --- | --- |
| [TheDiscDb](https://thediscdb.com) | The exact disc from its barcode, and title search | None |
| [UPCitemdb](https://www.upcitemdb.com) | A shop title when TheDiscDb does not know the barcode. The app asks you to confirm the film. | None, 100 lookups a day |
| [TMDB](https://www.themoviedb.org) | More films in title search | Your own free key, optional |

TheDiscDb had about 2,200 film barcodes in December 2026, nearly all US releases. Expect to type the title for many other discs, especially imports.

The app does not read the printed cover. It reads the barcode only.

## Build

You need JDK 17 or newer and the Android SDK (platform 35).

```sh
./gradlew assembleRelease     # app/build/outputs/apk/release/app-release.apk
```

The release is signed with the debug key of the computer that builds it. Android only installs an update signed with the same key, so on another computer, save a backup and uninstall the old app first. Use a real signing key before sharing it widely.

## Test

```sh
node --test                          # barcode, lookup and backup rules
./gradlew connectedDebugAndroidTest  # the real app, on an attached device or emulator with internet
```

The device tests install a separate copy, `io.github.seriousrising.discshelf.debug`, so they do not touch a real collection.

## Code

| File | Job |
| --- | --- |
| `app/src/main/assets/lookup.js` | Barcodes, lookups and the backup format |
| `app/src/main/assets/app.js`, `index.html`, `app.css` | The page |
| `app/src/main/java/.../MainActivity.kt` | What a page cannot do: scan, save, fetch and pick files |

## License

MIT, see [LICENSE](LICENSE). The Archivo font has its own license in [licenses](licenses/archivo-OFL.txt).

This product uses the TMDB API but is not endorsed or certified by TMDB.
