// Physics as a classic script a page injects on first use: the lazy load left
// to a page that cannot import modules, such as one opened from file://.
import "./page-types";
import { measure } from "./physics";

window.motionPhysics = { measure };
