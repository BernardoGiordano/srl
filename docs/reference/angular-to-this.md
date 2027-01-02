# Angular to this

| Angular | Here |
|---|---|
| `signal` / `computed` / `effect` | same names, `@core/foundation/reactive.js`, `.value` in JS, bare in templates |
| `ChangeDetectionStrategy.OnPush` | automatic; reading a signal in a template subscribes |
| `templateUrl` | derived: the sibling `.html` of the module in `defineComponent` |
| `{{ }}` / `[prop]` / `(event)` | same, plus `[?attr]` and `[.prop]` |
| `*ngIf` / `*ngFor` / `trackBy` | `*if` + `*else` / `*for` / `; key:` |
| `@else if` / `@switch` + `@case` | `*else *if`, chained |
| `[class.active]` / `[style.width.%]` | the same, joined with a static `class` or `style` |
| `[attr.aria-label]` | `[aria-label]` |
| `imports: [...]` | `uses: [UiCard]` in the component's definition |
| `inject()` / providers | `@core/foundation/inject.js`, root scope only |
| `DestroyRef` | `this.lifetime`, a DOM `AbortSignal` |
| `resource()` / `rxResource()` | `resource()`, `@core/foundation/resource.js` — reloaded by a call rather than by tracking its loader's reads |
| `ngOnInit` / `ngOnDestroy` | `onMount()` / `onDestroy()` |
| `ng-content` / `<slot>` | `<x-content>`, `@core/elements/projection.js` |
| `NgComponentOutlet` | `<x-outlet>`, driven by a signal |
| `ActivatedRoute.params` | `routeParams`, merged across the matched chain |
| `canActivate` / `loadComponent` | `canActivate` returning `true` or a path / `load` resolving the class |
| `CanDeactivate` | `canDeactivate` on the route, told the element it guards |
| `resolve` / `withComponentInputBinding` | `resolve` on the route, each value assigned to the element property its key names |
| `children` / `<router-outlet>` | `children` / `<x-route-outlet>` |
| Route `title` / `TitleStrategy` / `Meta` | `head` on the route, an object or a function of its resolved data. A deeper level wins, a tag no level names shows the fallback's, and a prerendered document carries it |
| `RenderMode.Client` / `RenderMode.Prerender` / `RenderMode.Server` | The default / `srl build --prerender <route>`, or `pages` on the route with `srl build --pages` / `createRenderer()` from `@srljs/cli/server/renderer.mjs`, which is experimental. All three use one artifact ([Rendering](../guide/rendering.md)) |
| `getPrerenderParams` | `pages` on the route, `true`, an array of params or a function that returns either. It runs in the application, so it may call `inject`, and a child gets its parents' params. `srl prerender --pages` asks again after the build. ADR-0167 |
| `status` on a server route / `RESPONSE_INIT` | `status` on the route, a number or a function of its resolved data |
| `RedirectCommand` from a resolver whose record is missing | An error whose `status` is 404 or 410, which `ApiError` carries. The `*` route shows at the same URL, and a server answers 404 |
| `withNavigationErrorHandler` | `navigationError`, a signal |
| `withEventReplay()` | Built in. A click on a prerendered control is held and repeated once per control, after the page is live and only if it still shows the same record. ADR-0161 |
| Hydration mismatch errors (`NG0500`) | `runtime/takeover` warnings from a build, and `srl:takeover` marks in the page |
| `FormControl` / `FormGroup` / `Validators` | `field()` / `group()` / `@core/forms/validators.js`, returning codes |
| A validator on a `FormGroup` or `FormArray` | the same, as a second argument: `group(fields, [ordered('start', 'end')])`. The code is the container's and `<ui-form-error>` shows it |
| `AsyncValidator` / `PENDING` | `field(v, rules, { async: [...] })` and `pending`, with the debounce, the supersession and the lifetime owned by the field. A submit awaits `form.whenSettled()` before `markSubmitted()` |
| `formControlName` + a Material field wrapper | `<ui-field [.field]>` around the control you already wrote |
| `control.disable()` / `form.disable()` | `field.setDisabled(true)` / `group.setDisabled(true)`, and the value stays in `values` ([the collection contracts](../guide/collection.md)) |
| `HttpInterceptor` | `AuthSession.fetch()` / `.json()`, `@auth/session.js` |
| A shared service injected into a remote | `mount(host)`, a frozen capability object |
| `$localize` (build-time, one bundle per locale) | `t()` (runtime, one deployment) |
| `{{ value \| pipe:arg }}` | the same syntax, as the call `pipe(value, arg)`. Event bindings refuse it, as Angular's do |
| `@Pipe` / `PipeTransform` | any template global or public component method; no class, no `pure` flag |
| `DatePipe` / `CurrencyPipe` | `dt` / `cur`, template globals |
| `ng new` / `ng g c` / `ng serve` / `ng build` | `srl new` / `srl g c` / `srl serve` / `srl build`, with the same short forms `n`, `g`, `c`, `s` and `b` |
| Module Federation | import map plus `app.manifest.json` |
| Federation `shared` singletons | one URL per dependency in the import map |
