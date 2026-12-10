import { main } from "./bypass.ts";

process.exitCode = await main(process.argv.slice(2), process.env);