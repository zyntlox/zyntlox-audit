import { main } from "./cli";
import { useLocalTimeouts } from "../engine/fetchTimeout";

// The CLI runs on your own computer: no serverless time limit, so slow answers are waited for (see fetchTimeout.ts).
useLocalTimeouts();

main(process.argv.slice(2)).then(
  // Exit only after stdout is fully written: when the output goes through a pipe (another program reading it),
  // process.exit() right after a large write would cut the JSON off (seen: output stopped at 64 KiB).
  // Exit only after stdout is fully written: when the output goes through a pipe (another program reading it),
  // process.exit() right after a large write would cut the JSON off (seen: output stopped at 64 KiB).
  (code) => process.stdout.write("", () => process.exit(code)),
  (err) => {
    process.stderr.write(`Unexpected error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  }
);
