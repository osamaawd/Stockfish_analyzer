STOCKFISH GAME ANALYZER - install on your phone
================================================

The app must be opened through a web address (https:// or http://localhost),
not by tapping index.html in a file manager: browsers block the engine on
file:// pages.

OPTION A - Free permanent hosting (recommended, about 10 minutes, once)
  1. Make a free account at github.com.
  2. Create a new public repository, e.g. "stockfish-analyzer".
  3. "Add file" > "Upload files": upload EVERYTHING from this folder,
     keeping the lib/ and engine/ folders.
  4. Settings > Pages > Source: "Deploy from a branch", branch "main", folder "/ (root)". Save.
  5. After a minute, open https://YOUR-NAME.github.io/stockfish-analyzer/ in Chrome on the phone.
  6. Chrome menu (three dots) > "Add to Home screen" / "Install app".
  From then on it opens from its own icon and works with no internet.

OPTION C - Your own website (cPanel / Apache, e.g. quaeng.com/chess/)
  1. cPanel > File Manager > open the folder of the website (for quaeng.com: www.quaeng.com).
  2. Upload "Stockfish-Analyzer-website.zip" there, right-click it > Extract. It makes a folder named "chess"
     (or updates the one that is there).
  3. Check that index.html and .htaccess are directly inside chess, not in chess/chess
     (Settings (top right) > "Show Hidden Files" to see .htaccess). Delete the zip.
  4. Open https://quaeng.com/chess/ . .htaccess turns on multi-core from the first visit.
  Link it from your Products menu as a normal link (do not put it inside an iframe).

OPTION B - Fully on the phone, no account (uses Termux)
  1. Install Termux (from F-Droid or Google Play).
  2. Copy this folder to the phone, e.g. Download/stockfish-analyzer.
  3. In Termux:
       termux-setup-storage
       pkg install python
       cd ~/storage/downloads/stockfish-analyzer
       python -m http.server 8080
  4. In Chrome open http://localhost:8080 , then menu > "Add to Home screen".
  After the first visit the app is cached; it also opens offline.

chess.com button
  "Analyse my last chess.com game" asks for your chess.com username once, fetches your newest
  finished game from chess.com's public data (no password) and starts the review at once.
  It works in the installed version; claude.ai's viewer does not allow pages to contact chess.com.

Opening the app
  With a chess.com username saved (and "Open on my last chess.com game" on in Settings), the app
  fetches your newest game when it opens and reviews it; a game already reviewed shows its saved
  review at once. Reviews are kept on the device.
  Bulb button: shows the best move in the current position; tap it again to play it.

Screenshot
  Explain tab > "From a screenshot", or paste / drop a picture. The app finds the board, reads the pieces and
  opens the editor so you can check them. On Android, the installed app also appears in the Share menu.
  Works with 2D boards from websites and apps, not with photos of a real board. Nothing is uploaded.

Game review
  When a review is ready, a summary opens: message, graph, players, accuracy and the number of moves of every kind.
  Tap a number or the graph to jump there. "Continue review" opens the board, one move at a time.
  Next goes to the next key move (Settings > Next button in the review: Every move); the arrows go move by move.
  Best plays the best move INSTEAD of the move on the board; Explain gives the reasons step by step; "Got it" closes them.
  Your own line: play any move on the review board, for both sides. Stockfish gives every move its label (Best,
  Excellent, Blunder and so on), and one arrow shows the best move for the side to move; its name in the message can
  be tapped to play it. The row of moves shows "Your line". Best and Explain work there too. "Back to game" returns.

Review screen
  Message on top (label, evaluation, reason), players with clock, accuracy and captured pieces, moves in one row.
  Buttons: Explain (full explanation), Best (best move here), Retry (find a better move than the one played), Next.
  Settings > App colours: Dark (default), Light, or same as the device.

Positions Stockfish refuses
  More than 8 pawns, or more extra pieces than promotions allow. The app says why and looks for a mate in 1 or 2 itself.

My games (button at the top)
  "Study" takes your last 20, 50 or 100 chess.com games (or a PGN file, for example from lichess) and reviews them one
  after the other while the app is open. You can pause it or use the rest of the app meanwhile; every finished game is
  saved. Then the page shows what costs you the most: the reasons of your big mistakes with examples, the part of the
  game where they happen, winning positions that slipped away, and games lost on time. The study uses a quicker search
  than a normal review; open a game and tap "Review it in full depth" for the full one.
  The reasons come from fixed rules on Stockfish's lines. Most of them fit, but some are debatable: use the totals, not one label.

Trainer (button at the top)
  Mistakes: positions from your own games where you went wrong. Find a better move. A solved position comes back
  after 1, 3, 7 and 21 days, then it is learned; after a wrong try or a hint it comes back tomorrow. 10 new ones a day.
  Openings: London System, Caro-Kann and Slav with a reason for every move, and practice from memory.
  Pawn storm: how to defend when pawns run at your king or your pieces. 7 rules, then 9 kinds of storm
  (6 when you play Black, 3 when you play White). Each has a lesson with a
  reason for every move, positions to solve, and "Hold it": Stockfish storms, and you hold for 12 moves.
  Win it: winning positions to play out against Stockfish.

Backup
  My games > Backup. Games, cards and settings are saved only in the browser. "Save backup file" makes one file;
  "Restore from file" adds it to what is there (nothing is deleted), also on another phone or computer.

Explain tab
  Tap "Set up a position" to place pieces or paste a FEN, or open the tab during any game. Play a move
  and the app explains it: the label, the reasons, what was better and why, how play continues, and
  what matters in the new position. "Take back" lets you try another move. Works offline.

Move labels
  Every reviewed move gets a chess.com-style label: Brilliant, Great, Best, Excellent, Good, Book,
  Inaccuracy, Mistake, Miss, Blunder. Book moves and opening names come from lichess's CC0 opening list.

Speed
  - Game review runs several Stockfish engines in parallel (one per processor core, up to 16;
    change it in Settings > Review engines), in every version.
  - The first results appear after a few seconds; the key moments are then checked deeper and corrected.
  - Review tab > Fast: spends 40% of the work on each key moment. The accuracy score is less exact.
  - Live analysis uses all cores (multi-threaded Stockfish) in the installed version
    (Option A or B). The first time you open it, the page reloads itself once to switch this on.
    Settings > Threads lets you choose how many cores to use.

Files
  index.html, trainer.html, v20/      the app
  lib/                                board (chessground, GPL-3.0) and rules (chess.js, BSD-2)
  engine/                             Stockfish 19 Lite WebAssembly, single- and multi-threaded (GPL-3.0, see COPYING.txt)
  fonts/                              Inter and Barlow Condensed (SIL Open Font License)
  sw.js, manifest.webmanifest, icons  offline install
