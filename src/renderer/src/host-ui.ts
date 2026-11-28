// The shell's components that modules can use. They are part of the module contract, so a change
// that breaks them needs a new contract version. scripts/build-module.mts reads the names from this
// file, which may only hold `export { ... } from` statements.
export { Button } from './components/ui/button'
