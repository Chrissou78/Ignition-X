import { isStaleBuildError, mayReload } from "./staleBuild.js";

let failures = 0;
function check(name: string, cond: boolean) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}`);
  if (!cond) failures++;
}

check("a ChunkLoadError is a stale build", isStaleBuildError({ name: "ChunkLoadError", message: "x" }));
check("the webpack message is recognised", isStaleBuildError({ name: "Error", message: "Loading chunk 955 failed.\n(error: https://ignition-x.com/_next/static/chunks/955-a41434877e1c498e.js)" }));
check("a CSS chunk too", isStaleBuildError({ message: "Loading CSS chunk 12 failed." }));
check("any other error is not", !isStaleBuildError({ name: "TypeError", message: "Cannot read properties of undefined" }));
check("nothing is not", !isStaleBuildError(null));
check("first time may reload", mayReload(null, 1_000_000));
check("not again within 30 s", !mayReload(1_000_000, 1_000_000 + 29_999));
check("again after 30 s", mayReload(1_000_000, 1_000_000 + 30_000));

console.log(failures === 0 ? "\nAll stale build checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
