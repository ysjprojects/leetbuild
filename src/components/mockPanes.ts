/**
 * The mock interview's scenario-page components, a chunk of their own: the editor (CodeMirror) and
 * the Markdown the brief and the debrief render (its code highlighting uses CodeMirror's grammars).
 * Loaded through `loadMockPanes`, never imported directly, so the picker does not download them.
 */
export {default as Markdown} from './Markdown';
export {default as StepEditor} from './StepEditor';
