// Public CI receives file locations and counts only. Never serialize errors, bodies,
// titles containing fixture data, screenshots, cookies, stdout or attachments.
import { basename } from "node:path";

export default class Summary {
  printsToStdio() {
    return true;
  }
  onBegin(_config, suite) {
    this.tests = suite.allTests();
    console.log("Running", this.tests.length, "browser checks");
  }
  onStdOut() {}
  onStdErr() {}
  onTestEnd(test, result) {
    if (result.status === test.expectedStatus || result.status === "skipped")
      return;
    const file = basename(test.location.file);
    const at = result.errors?.find(e => e.location?.file === test.location.file)?.location;
    const project = test.parent.project()?.name;
    console.log(
      /^[\w.-]+\.spec\.js$/.test(file) ? file : "browser check",
      test.location.line,
      result.status,
      "attempt",
      result.retry + 1,
      ["desktop-chromium", "mobile-chromium", "mobile-webkit"].includes(project) ? project : "",
      Number.isSafeInteger(at?.line) ? at.line : "",
    );
  }
  onEnd(result) {
    const counts = { expected: 0, skipped: 0, flaky: 0, unexpected: 0 };
    for (const t of this.tests ?? []) counts[t.outcome()]++;
    console.log(result.status, counts);
  }
}
