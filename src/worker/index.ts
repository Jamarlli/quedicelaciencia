import { createApp } from "./app";

// La web (public/) la sirve Cloudflare como estáticos; este Worker solo atiende /api/*
export default createApp();
