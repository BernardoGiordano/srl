import { html, render } from 'lit';

/**
 * A resolver that asks the platform one question for each case. A case that throws says the
 * error's name, so one missing API doesn't hide the cases beside it.
 *
 * Each case gets an element of its own in the page, which goes once the case has answered.
 *
 * @param {Record<string, (stage: HTMLElement) => unknown>} probes
 */
export const ask = (probes) => async () => {
  const answers = [];
  for (const [name, probe] of Object.entries(probes)) {
    const stage = document.body.appendChild(document.createElement('div'));
    let said;
    try {
      said = JSON.stringify(await probe(stage)) ?? 'undefined';
    } catch (error) {
      said = `throws ${error.name}`;
    }
    stage.remove();
    answers.push({ name, said });
  }
  return answers;
};

/** What a call says, or the name of the error it throws. @param {() => unknown} call */
export const outcome = (call) => {
  try {
    return call() ?? 'ok';
  } catch (error) {
    return error.name;
  }
};

/**
 * Markup as nodes. The page's policy refuses text as markup, and admits what lit parses.
 *
 * @param {string} markup
 * @returns {Node[]}
 */
export const nodes = (markup) => {
  const parsed = document.createElement('div');
  render(html(Object.assign([markup], { raw: [markup] })), parsed);
  return [...parsed.childNodes].filter((node) => node.nodeType !== 8 || node.data !== '');
};

/** @param {HTMLElement} stage @param {string} markup @returns {HTMLElement} its first element */
export const put = (stage, markup) => {
  stage.replaceChildren(...nodes(markup));
  return stage.firstElementChild;
};
