import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

let report = 'sccache unavailable. Caching was disabled for this job.';
if (process.env.RUSTC_WRAPPER) {
  try {
    const stats = execFileSync(process.env.RUSTC_WRAPPER, ['--show-stats'], { encoding: 'utf8', timeout: 10000 });
    report = `\`\`\`text\n${stats}\n\`\`\``;
    if (/^Compile requests +0\s*$/m.test(stats)) {
      report += '\n\nNo requests recorded. The build may have skipped compilation or the server may have restarted.';
    }
  } catch {
    report = 'Could not retrieve sccache statistics.';
  }
}
appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## sccache statistics\n\n${report}\n`);
