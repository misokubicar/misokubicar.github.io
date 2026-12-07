import ParamHashRouter from "./paramHashRouter.js";
import Routes from "./routes.js";
import { initGoogleSignIn } from "./googleSignIn.js";
import { initLightbox } from "./ui.js";

initGoogleSignIn();
initLightbox();

window.router = new ParamHashRouter(Routes, "welcome");
