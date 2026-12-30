// The board has one theme, green. Its colours are in the style sheets of index.html and trainer.html (--sq-…).
// Arrow colours that stand out on it: the better move, and the running analysis.
export const HINT = '#1660b8', LIVE = '#003088';
// Look of the app around the board: dark (default), light, or whatever the device uses.
export const savedLook = () => { try { return localStorage.getItem('sfa-look') || 'dark'; } catch (e) { return 'dark'; } };
export const saveLook = v => { try { localStorage.setItem('sfa-look', v); } catch (e) {} };
export const applyLook = v => { document.documentElement.style.colorScheme = v === 'light' ? 'light' : v === 'auto' ? 'light dark' : 'dark'; };
try { localStorage.removeItem('sfa-board'); } catch (e) {} // left over from versions with several board themes
