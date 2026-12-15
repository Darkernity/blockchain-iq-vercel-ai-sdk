import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { quote } from '../src/recipes.mjs'

const load = path => JSON.parse(readFileSync(new URL(path, import.meta.url)))
const catalog = load('../evidence/catalog.json')
export function score() {
  const tasks = load('tasks.json')
  const wrong = []
  for (const [task, recipe, endpoint, {expectDays, ...input} = {}] of tasks) {
    try {
      const card = quote(catalog, {task, ...input})
      if (card.task.id !== recipe || card.selected.id !== endpoint || (expectDays && card.task.days !== expectDays))
        wrong.push({task, recipe, endpoint, actual:card.task, selected:card.selected.id})
    } catch (e) {
      if (recipe !== 'clarify' || e.message !== 'CLARIFY_TASK') wrong.push({task, recipe, error:e.message})
    }
  }
  return { correct: tasks.length - wrong.length, incorrect: wrong.length, total: tasks.length, wrong }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = score()
  console.log(JSON.stringify(report,null,2))
  if (report.incorrect) process.exitCode = 1
}
