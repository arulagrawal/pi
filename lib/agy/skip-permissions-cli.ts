import { main } from "./skip-permissions.ts";

process.exitCode = main(process.argv.slice(2), process.env);