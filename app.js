import MAIN from "./CORE/MAIN.js";
import EXPRESS from "express";

// Create the Express instance so we can pre-configure before INIT
const APP = EXPRESS();

// Disable Express default ETag - we send custom ETag from ROUTER_CONTENT
APP.set('etag', false);

// Behind a reverse proxy (e.g., Nginx Proxy Manager), trust proxy for correct IPs
APP.set('trust proxy', 1);

// Hand off to your main initializer
MAIN.INIT(APP);