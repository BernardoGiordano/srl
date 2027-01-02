import { outcome, put } from './ask.js';

/** The events of these types an element hears, as they come. */
const hear = (element, ...types) => {
  const heard = [];
  for (const type of types) element.addEventListener(type, (event) => heard.push(event.newState === undefined ? type : `${type} ${event.newState}`));
  return heard;
};

const turn = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Names markup can't hold, and names it can. */
const NAMES = ['', 'a b', 'a\tb', 'a>b', 'a/b', 'x onerror=alert(1)', '><img', 'a', 'x-y', 'data-é', 'aria-label', 'xlink:href', '_a'];

const ESCAPED = ['', 'plain', '1a', '-', '-1', '--x', 'a b', 'é', 'a.b:c#d', '\u0000', '\u0001', 'x"y', '_ok'];

export const dom = {
  'a dialog opens over the page': (stage) => {
    const dialog = put(stage, '<dialog><button>Keep</button></dialog>');
    dialog.showModal();
    return [dialog.open, dialog.matches(':modal'), stage.innerHTML, document.activeElement?.localName];
  },
  'a dialog opens in the page': (stage) => {
    const dialog = put(stage, '<dialog>Hello</dialog>');
    dialog.show();
    return [dialog.open, dialog.matches(':modal'), stage.innerHTML, outcome(() => dialog.showModal())];
  },
  'a dialog that is open opens again': (stage) => {
    const dialog = put(stage, '<dialog>Hello</dialog>');
    dialog.showModal();
    return [outcome(() => dialog.showModal()), outcome(() => dialog.show())];
  },
  'a dialog outside the page': () => outcome(() => document.createElement('dialog').showModal()),
  'a dialog closes': async (stage) => {
    const dialog = put(stage, '<dialog>Hello</dialog>');
    const heard = hear(dialog, 'beforetoggle', 'toggle', 'close', 'cancel');
    dialog.showModal();
    dialog.close('kept');
    const before = dialog.returnValue;
    dialog.close('again');
    await turn();
    return [dialog.open, dialog.matches(':modal'), before, dialog.returnValue, stage.innerHTML, heard.slice(0, 2), heard.slice(2).sort()];
  },
  'a popover opens': async (stage) => {
    const panel = put(stage, '<div popover="manual">Hello</div>');
    const heard = hear(panel, 'beforetoggle', 'toggle');
    const before = panel.matches(':popover-open');
    panel.showPopover();
    const open = panel.matches(':popover-open');
    await turn();
    const again = outcome(() => panel.showPopover());
    const toggled = panel.togglePopover();
    await turn();
    return [before, open, again, toggled, panel.matches(':popover-open'), stage.innerHTML, heard];
  },
  'what a popover may be': (stage) => {
    const panel = put(stage, '<div>Hello</div>');
    const said = [panel.popover, outcome(() => panel.showPopover())];
    for (const value of ['', 'auto', 'MANUAL', 'nonsense', null]) {
      panel.popover = value;
      said.push([panel.popover, panel.getAttribute('popover')]);
    }
    return [...said, 'popover' in panel, outcome(() => Object.assign(document.createElement('div'), { popover: 'auto' }).showPopover())];
  },
  'a name for an attribute': () => NAMES.map((name) => outcome(() => document.createElement('div').setAttribute(name, ''))),
  'a name for an attribute that is toggled': () => NAMES.map((name) => outcome(() => String(document.createElement('div').toggleAttribute(name)))),
  'a name for an attribute in a namespace': () => NAMES.filter((name) => !name.includes(':')).map((name) => outcome(() => document.createElement('div').setAttributeNS(null, name, ''))),
  'a name for an element': () => NAMES.map((name) => outcome(() => document.createElement(name).localName)),
  'a name for an element in a namespace': () => NAMES.filter((name) => !name.includes(':')).map((name) => outcome(() => document.createElementNS('http://www.w3.org/2000/svg', name).localName)),
  'a name for a data property': () => ['aB', 'a-b', 'a b', 'a>b', 'x'].map((name) => outcome(() => { document.createElement('div').dataset[name] = ''; })),
  'a name for a class': () => ['a', '', 'a b'].map((name) => outcome(() => document.createElement('div').classList.add(name))),
  'markup from odd names the parser read': (stage) => {
    put(stage, '<p =a b"c=1 <d>text</p>');
    const copied = stage.firstElementChild.cloneNode(true);
    return [stage.innerHTML, copied.outerHTML];
  },
  'CSS.escape': () => ESCAPED.map((text) => CSS.escape(text)),
  'CSS.escape finds an element': (stage) => {
    const found = put(stage, '<p id="1 a.b">found</p>');
    return stage.querySelector(`#${CSS.escape(found.id)}`)?.textContent;
  },
  'the focus moves': (stage) => {
    put(stage, '<input id="a"><button id="b" disabled></button><p id="c">text</p><a id="d" href="/x">x</a><div id="e" tabindex="-1"></div>');
    return [...stage.children].map((element) => {
      element.focus();
      return document.activeElement?.id;
    });
  },
  'the focus leaves': (stage) => {
    const input = put(stage, '<input id="a">');
    input.focus();
    input.blur();
    const blurred = document.activeElement?.localName;
    input.focus();
    input.remove();
    return [blurred, document.activeElement?.localName];
  },
  'what hears the focus': (stage) => {
    put(stage, '<input id="a"><input id="b">');
    const [first, second] = stage.children;
    const heard = [hear(first, 'focus', 'blur', 'focusin', 'focusout'), hear(stage, 'focusin', 'focusout', 'focus')];
    first.focus();
    second.focus();
    return [document.hasFocus(), ...heard];
  },
  'a click': async (stage) => {
    const box = put(stage, '<input type="checkbox"><label><input type="radio" name="r" value="1"></label><button disabled>x</button>');
    const heard = hear(stage, 'click', 'input', 'change');
    box.click();
    stage.querySelector('[type=radio]').click();
    stage.querySelector('button').click();
    return [box.checked, stage.querySelector('[type=radio]').checked, heard];
  },
  'selectors': (stage) => {
    put(stage, '<ul><li class="a">1</li><li>2</li><li lang="it">3</li><li><b></b></li></ul>');
    return [
      'li:nth-child(2)', 'li:nth-child(odd)', 'li:nth-last-child(1)', 'li:first-of-type', 'li:last-of-type', 'li:nth-of-type(3n)',
      'b:empty', 'b:only-child', ':root', 'li:has(b)', 'li:not(.a, :last-child)', 'ul > :is(.a, [lang])', 'li:where(.a)', 'option:checked', 'input:required', 'a:any-link', 'li:lang(it)', 'x-y:defined',
    ].map((selector) => outcome(() => stage.querySelectorAll(selector).length));
  },
  'a selector no browser reads': (stage) => ['li:nonsense', '[', 'a >', ''].map((selector) => outcome(() => stage.querySelector(selector))),
  'nodes': (stage) => {
    const list = put(stage, '<ul><li>1</li>two<!--3--></ul>');
    list.append('four');
    const range = [list.firstChild.nodeName, list.childNodes.length, list.children.item(0).textContent];
    list.normalize();
    return [range, list.innerHTML, list.contains(null), list.firstChild.isEqualNode?.(list.firstChild.cloneNode(true)), outcome(() => list.removeChild(stage)), outcome(() => list.append(stage))];
  },
  'a list of nodes follows what changes': (stage) => {
    const list = put(stage, '<ul><li>1</li></ul>');
    const [nodes, children] = [list.childNodes, list.children];
    list.append(document.createElement('li'));
    return [nodes.length, children.length];
  },
  'markup given as text': (stage) => [
    outcome(() => { stage.innerHTML = '<p>1</p>'; }),
    outcome(() => stage.insertAdjacentHTML('beforeend', '<p>2</p>')),
    outcome(() => { stage.appendChild(document.createElement('p')).outerHTML = '<p>3</p>'; }),
    outcome(() => { document.createElement('template').innerHTML = '<p>4</p>'; }),
    outcome(() => { document.createElement('iframe').srcdoc = '<p>5</p>'; }),
  ],
  'styles': (stage) => {
    const box = put(stage, '<p style="color:red;margin: 0px auto">x</p>');
    box.style.width = '10px';
    box.style.setProperty('--own', ' 1 ');
    box.style.color = '';
    return [box.style.width, box.style.getPropertyValue('--own'), box.style.color, box.style.removeProperty('width'), box.style.width];
  },
  'a style a browser rewrites': (stage) => {
    const box = put(stage, '<p>x</p>');
    Object.assign(box.style, { margin: '0', color: '#ff0000', width: 'nonsense', inset: 'auto', top: '1px' });
    return [box.getAttribute('style'), box.style.length, 'width' in box.style];
  },
  'properties that follow an attribute': (stage) => {
    put(stage, '<a href="../x?y#z" target="_blank">a</a><img src="/i.png" width="7"><button></button><div hidden contenteditable draggable="true" tabindex="3"></div><td>');
    const [link, image, button, box] = stage.children;
    return [link.pathname, link.search, link.hash, link.text, link.tabIndex, link.draggable, image.width, image.draggable, button.type, button.tabIndex, box.hidden, box.isContentEditable, box.contentEditable, box.draggable, box.tabIndex, box.dir, box.innerText];
  },
  'ARIA properties': (stage) => {
    const box = put(stage, '<div role="note" aria-label="x">x</div>');
    box.ariaExpanded = 'true';
    return [box.role, box.ariaLabel, box.ariaHidden, stage.innerHTML];
  },
  'a template': (stage) => {
    const template = put(stage, '<template><p>1</p></template>');
    stage.append(template.content.cloneNode(true), document.importNode(template.content, true));
    return [stage.innerHTML, template.childNodes.length, template.content.childNodes.length];
  },
  'an element of an unknown class': () => [document.createElement('p').constructor.name, document.createElement('x-y').constructor.name, document.createElement('blink').constructor.name, document.createElement('pre').constructor.name, document.createElement('picture').constructor.name],
};
