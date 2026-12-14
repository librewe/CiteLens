import { readFile } from 'node:fs/promises'
import { newRun, survey } from './survey.js'
const controller = new AbortController()
process.on('SIGINT', () => controller.abort())
try {
  const run = newRun(JSON.parse(await readFile(process.argv[2] || 'examples/chen.json', 'utf8')))
  const root = process.argv.includes('--archive') ? 'runs' : '.local/runs'
  console.log('开始探索', run.id, run.input)
  await survey(run, {
    root,
    signal: controller.signal,
    onChange: (r) => console.log(r.status, r.events.at(-1).detail),
  })
  console.log(run.stats, run.issues, root + '/' + run.id + '/report.html')
  if (run.status === 'failed') process.exitCode = 1
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
}
