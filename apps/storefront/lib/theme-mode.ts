/** Where the browser keeps a learner's light or dark choice. */
export const THEME_MODE_KEY = "courselit-learner-theme-mode";

/**
 * Runs in `<head>`, before the first paint: a learner who chose dark mode
 * gets the `dark` class at once, so pages and their loading states never
 * show in light first. `SchoolThemeModeProvider` keeps the class in step
 * afterwards.
 */
export const THEME_MODE_SCRIPT = `try{if(localStorage.getItem("${THEME_MODE_KEY}")==="dark")document.documentElement.classList.add("dark")}catch(e){}`;
