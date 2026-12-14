export const THEME_KEY = 'crew.theme';

/** Runs in <head> before first paint so a saved light theme doesn't flash dark. */
export const THEME_INIT_SCRIPT = `try{if(localStorage.getItem('${THEME_KEY}')==='light')document.documentElement.dataset.theme='light'}catch(e){}`;
