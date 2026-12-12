import { register } from 'node:module'

const loaderSource = `
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context)
  } catch (err) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\\.[a-z0-9]+$/i.test(specifier)
    ) {
      return await nextResolve(specifier + '.ts', context)
    }
    throw err
  }
}
`

register('data:text/javascript,' + encodeURIComponent(loaderSource), import.meta.url)
