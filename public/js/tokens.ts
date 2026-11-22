import type { DeclarationState, Token } from '../../src/types';
import { hasDragged } from './gesture';

/**
 * What the token layer needs to draw one. Derived from the server's `Token` so the field
 * names and the token_type union cannot drift; the layer has no use for the rest of the row.
 */
export type TokenData = Pick<Token, 'id' | 'name' | 'color' | 'x' | 'y' | 'state'> & {
  token_type?: Token['token_type'];
};

/** One mark on a ring: whose attack it is, how far it has got, and the number if one was sent. */
export interface TokenPip {
  id: string;
  color: string;
  state: DeclarationState;
  damage: number | null;
  /**
   * This exchange is waiting on whoever is looking at *this* screen (#73).
   *
   * Only ever set on one side of an exchange, and only on the client whose turn it is: a pulse
   * means "you owe an input", so a pulse on somebody else's obligation would be noise during a
   * fight. An open one pulses the token — the answer is about the token. One waiting for a number
   * pulses the pip, because the number goes in the pip.
   */
  owed: boolean;
}

export interface TokenController {
  /** The layer's own element, so a caller can hide it without clearing the tokens it holds. */
  element: SVGSVGElement;
  addToken(token: TokenData): void;
  removeToken(tokenId: string): void;
  renameToken(tokenId: string, name: string): void;
  /** Standing, down or gone. Only the GM's message ever changes it (#61). */
  setTokenState(tokenId: string, state: Token['state']): void;
  moveToken(tokenId: string, x: number, y: number): void;
  enableDrag(tokenId: string, onMove: (x: number, y: number) => void): void;
  enableDragAll(onMove: (tokenId: string, x: number, y: number) => void): void;
  isDragging(): boolean;
  /** The token this layer holds under that id, or null when it belongs to the other layer. */
  getToken(tokenId: string): TokenData | null;
  /** Rings the token whose menu is open. Pass null to clear; a foreign id is a no-op. */
  setSelected(tokenId: string | null): void;
  /**
   * The declarations pointing at each token, in arrival order (#72). Keyed by target; ids this
   * layer does not hold are ignored, so both layers can be handed the same map.
   *
   * The layer knows nothing about who is attacking whom — only that a ring can carry marks. The
   * caller resolves each colour, because it is the one that knows what a sourceless declaration
   * means.
   */
  setDeclarations(byTarget: Map<string, TokenPip[]>): void;
  render(): void;
  handlePointerDown(ev: PointerEvent): void;
  handlePointerMove(ev: PointerEvent): void;
  handlePointerUp(): void;
  clear(): void;
}

const DEFAULT_RADIUS = 20;
const FONT_SIZE = 12;
/** Apple HIG asks for 44pt; half of that is the radius a fingertip can reliably land. */
const MIN_TOUCH_PX = 22;
/**
 * How far outside the token the "held" halo sits, in *screen* pixels. A fingertip covers the token
 * it just grabbed, so feedback drawn under it says nothing; the halo has to clear the finger. It is
 * a ring rather than a larger token because the drawn radius is the party's footprint and must not
 * appear to change while being moved.
 */
const HELD_HALO_PX = 14;
/**
 * A pip is smaller than the token it sits on, so it needs the screen-space floor harder than the
 * token does: drawn in image pixels alone it is a smudge at the zoom a fight is played at.
 */
const PIP_MIN_PX = 9;
/** One breath. Slow enough to be a heartbeat rather than a blink at the edge of vision. */
const PULSE_MS = 1400;
/** A pulse redraw budget: fifteen frames a second is a breath, and a quarter of the work (#20). */
const PULSE_FRAME_MS = 66;

/** 0 to 1 and back, shared by every pulse on screen so they breathe together. */
function pulsePhase(): number {
  return (Math.sin((Date.now() / PULSE_MS) * Math.PI * 2) + 1) / 2;
}

/** Waiting on the person at this screen to put a number in it. */
function pipAwaitsNumber(pip: TokenPip): boolean {
  return pip.owed && pip.state === 'not_parried' && pip.damage === null;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** One SVG element with its attributes set. Numbers are written as they are; the viewBox is image pixels. */
function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  ...children: SVGElement[]
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  node.append(...children);
  return node;
}

/**
 * Text outlined dark under a white fill, so it holds on a light map and a dark one alike.
 * `paint-order` puts the outline behind the fill, so the outline never eats into the glyph.
 */
function outlinedText(
  content: string,
  attrs: Record<string, string | number>,
  outline: number
): SVGTextElement {
  const text = svg('text', {
    'text-anchor': 'middle',
    'font-family': 'system-ui, sans-serif',
    'font-weight': 'bold',
    fill: '#ffffff',
    stroke: 'rgba(0,0,0,0.85)',
    'stroke-width': outline,
    'stroke-linejoin': 'round',
    'paint-order': 'stroke',
    ...attrs,
  });
  text.textContent = content;
  return text;
}

/**
 * The shape half of a state: a bar through an unconscious token, a cross through a dead one.
 *
 * Outlined the way the name label is, so it holds on a light map and a dark one alike, and sized
 * off the radius so it survives the adventure's token size being anything.
 */
function stateGlyph(x: number, y: number, r: number, state: 'unconscious' | 'dead'): SVGGElement {
  const reach = r * 0.55;
  const d =
    state === 'dead'
      ? `M${x - reach} ${y - reach}L${x + reach} ${y + reach}M${x + reach} ${y - reach}L${x - reach} ${y + reach}`
      : `M${x - reach} ${y}L${x + reach} ${y}`;
  return svg(
    'g',
    { fill: 'none', 'stroke-linecap': 'round' },
    svg('path', { d, stroke: 'rgba(0,0,0,0.85)', 'stroke-width': Math.max(4, r * 0.34) }),
    svg('path', { d, stroke: '#ffffff', 'stroke-width': Math.max(2, r * 0.18) })
  );
}

/**
 * The declarations aimed at a token, as coloured pips around the upper right of its ring (#72).
 *
 * Colour says whose attack it is: every token carries one, monsters included, so three pips on one
 * orc read as three named people with no lines drawn across the map. The upper right is the only
 * side that is free — the name label sits below and the menu hangs above.
 *
 * How far the exchange has got is the pip's *filling*, because a glyph at this size is mush (#73):
 *
 * - **open** — solid. Nothing has been said about it yet.
 * - **parried** — hollow, the colour reduced to a ring. Nothing landed, and nothing fills it.
 * - **not parried** — solid with a hole punched in it: the slot the number goes in.
 * - **the number** — filling that slot, which is the most useful thing this space can hold.
 *
 * Never faded with the token. An attack declared on something already down is still something the
 * table said, and the fade is about the token, not about what points at it.
 */
/**
 * Where a token's pips sit, in image coordinates, in the order they are drawn.
 *
 * They fan out from the upper right, which is the only side that is free — the name label sits
 * below the circle and the menu hangs above it.
 */
function pipLayout(
  x: number,
  y: number,
  r: number,
  scale: number,
  count: number
): { x: number; y: number; radius: number }[] {
  const radius = Math.max(r * 0.36, PIP_MIN_PX / scale);
  const ring = r + radius * 0.6;
  const step = (radius * 2.3) / ring;
  const first = -Math.PI / 4 - (step * (count - 1)) / 2;
  const spots = [];
  for (let i = 0; i < count; i++) {
    const angle = first + step * i;
    spots.push({ x: x + Math.cos(angle) * ring, y: y + Math.sin(angle) * ring, radius });
  }
  return spots;
}

function pipsGroup(
  x: number,
  y: number,
  r: number,
  scale: number,
  pips: TokenPip[],
  phase: number
): SVGGElement {
  const spots = pipLayout(x, y, r, scale, pips.length);
  const group = svg('g', {});
  pips.forEach((pip, i) => {
    const { x: px, y: py, radius: base } = spots[i]!;
    // A pip owing a number breathes in place rather than blinking: the number is going here, and
    // the space it will fill is the thing to draw attention to.
    const pipR = pipAwaitsNumber(pip) ? base * (1 + 0.22 * phase) : base;
    const parried = pip.state === 'parried';

    // Dark then bright, the way the name label is outlined: a player's colour has to hold on a
    // light map and a dark one alike.
    group.append(
      svg('circle', {
        cx: px, cy: py, r: pipR,
        fill: parried ? 'rgba(12,12,24,0.88)' : pip.color,
        stroke: 'rgba(0,0,0,0.55)',
        'stroke-width': Math.max(2, pipR * 0.4),
      }),
      svg('circle', {
        cx: px, cy: py, r: pipR,
        fill: 'none',
        stroke: parried ? pip.color : '#ffffff',
        'stroke-width': Math.max(1, pipR * 0.22),
      })
    );

    if (pip.state !== 'not_parried') return;
    if (pip.damage === null) {
      group.append(svg('circle', { cx: px, cy: py, r: pipR * 0.34, fill: 'rgba(12,12,24,0.85)' }));
      return;
    }
    const text = String(pip.damage);
    const size = pipR * (text.length > 2 ? 0.8 : text.length > 1 ? 1.0 : 1.35);
    group.append(
      outlinedText(
        text,
        { x: px, y: py, 'font-size': size, 'dominant-baseline': 'central' },
        Math.max(2, pipR * 0.28)
      )
    );
  });
  return group;
}

export function initTokenLayer(
  wrapper: HTMLElement,
  getImageSize: () => { w: number; h: number },
  screenToImage: (clientX: number, clientY: number) => { x: number; y: number },
  options?: {
    interactive?: boolean;
    getRadius?: () => number;
    getScale?: () => number;
    insertBefore?: HTMLElement;
    /** A press that lifted without dragging. The token was not moved. */
    onTapToken?: (tokenId: string) => void;
  }
): TokenController {
  const getRadius = options?.getRadius ?? (() => DEFAULT_RADIUS);
  const getScale = options?.getScale ?? (() => 1);

  /**
   * Grab radius in image pixels, floored at a finger-sized target on screen.
   * The drawn radius is in image space, so at fit-zoom on a tablet a 20px token
   * is only a few screen pixels wide — visually fine, impossible to hit.
   */
  function hitRadius(): number {
    const scale = getScale();
    return Math.max(getRadius(), MIN_TOUCH_PX / (scale > 0 ? scale : 1));
  }
  // Vector, not a canvas: the viewport zooms by CSS transform, and a bitmap the size of the map
  // turns names and damage numbers to mush at fight zoom. The browser rasterises SVG at the scale
  // it is shown. The viewBox is image pixels, so token coordinates go in unchanged.
  const layer = svg('svg', {});
  layer.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;';
  if (options?.interactive === false) {
    layer.style.pointerEvents = 'none';
  }
  if (options?.insertBefore) {
    wrapper.insertBefore(layer, options.insertBefore);
  } else {
    wrapper.appendChild(layer);
  }

  const tokens = new Map<string, TokenData>();
  let ownTokenId: string | null = null;
  let onMoveCallback: ((x: number, y: number) => void) | null = null;
  let dragAllMode = false;
  let onMoveAnyCallback: ((tokenId: string, x: number, y: number) => void) | null = null;
  let selectedTokenId: string | null = null;
  let declarations = new Map<string, TokenPip[]>();

  /**
   * The first token whose finger-sized hit area contains this point, own token first.
   *
   * The tie matters: standing on a friend must not cost a player the ability to drag themselves,
   * and their own is the only one they can move.
   */
  function tokenAtPoint(pos: { x: number; y: number }): TokenData | null {
    const r = hitRadius();
    let hit: TokenData | null = null;
    for (const token of tokens.values()) {
      const dx = pos.x - token.x;
      const dy = pos.y - token.y;
      if (dx * dx + dy * dy >= r * r) continue;
      if (token.id === ownTokenId) return token;
      if (!hit) hit = token;
    }
    return hit;
  }

  /**
   * Redraws while anything on this layer is waiting on the person looking at it, and not one frame
   * longer. A loop left running behind a quiet map costs a tablet exactly as much as a busy one
   * (#20), so it starts and stops with the obligation rather than with the layer.
   */
  let pulseFrame: number | null = null;
  let lastPulseAt = 0;

  function anythingPulses(): boolean {
    for (const [tokenId, pips] of declarations) {
      if (!tokens.has(tokenId)) continue;
      for (const pip of pips) if (pip.owed) return true;
    }
    return false;
  }

  function syncPulse(): void {
    const wanted = anythingPulses();
    if (wanted && pulseFrame === null) {
      const step = () => {
        pulseFrame = requestAnimationFrame(step);
        const now = Date.now();
        if (now - lastPulseAt < PULSE_FRAME_MS) return;
        lastPulseAt = now;
        render();
      };
      pulseFrame = requestAnimationFrame(step);
    } else if (!wanted && pulseFrame !== null) {
      cancelAnimationFrame(pulseFrame);
      pulseFrame = null;
      render();
    }
  }

  function render() {
    const { w, h } = getImageSize();
    if (w === 0 || h === 0) return;
    const viewBox = `0 0 ${w} ${h}`;
    if (layer.getAttribute('viewBox') !== viewBox) layer.setAttribute('viewBox', viewBox);

    const nodes: SVGElement[] = [];
    for (const token of tokens.values()) {
      const r = getRadius();
      const s = getScale() > 0 ? getScale() : 1;
      const isGmToken = token.token_type === 'monster' || token.token_type === 'npc';
      const down = token.state !== 'alive';

      const pips = declarations.get(token.id);
      // An open attack on this token is an answer its owner owes, and the answer is about the
      // token, so the token is what breathes.
      if (pips && pips.some((pip) => pip.owed && pip.state === 'open')) {
        const phase = pulsePhase();
        nodes.push(svg('circle', {
          cx: token.x, cy: token.y, r: r + (4 + 10 * phase) / s,
          fill: 'none',
          stroke: `rgba(255,255,255,${0.5 * (1 - phase) + 0.12})`,
          'stroke-width': 2.5 / s,
        }));
      }

      if ((dragging && pressCanMove && token.id === dragTokenId) || token.id === selectedTokenId) {
        nodes.push(svg('circle', {
          cx: token.x, cy: token.y, r: r + HELD_HALO_PX / s,
          fill: 'none',
          stroke: 'rgba(255,255,255,0.85)',
          'stroke-width': 2 / s,
        }));
      }

      // State is shape and weight, never hue: the colour is the only thing on the map that says
      // whose token this is, and greying a dead one out would spend it to say something else.
      const body = svg('g', {
        opacity: token.state === 'dead' ? 0.45 : token.state === 'unconscious' ? 0.65 : 1,
      });
      const circle = svg('circle', { cx: token.x, cy: token.y, r, fill: token.color });
      body.append(circle);
      if (isGmToken) {
        circle.setAttribute('stroke', 'rgba(255,255,255,0.6)');
        circle.setAttribute('stroke-width', '1.5');
        circle.setAttribute('stroke-dasharray', '3 3');
        // Type letter inside circle. The state glyph takes this spot when there is one: monster or
        // NPC is still read off the dashed ring and the name, and the state is the news.
        if (!down) {
          const letter = svg('text', {
            x: token.x, y: token.y,
            'text-anchor': 'middle',
            'dominant-baseline': 'central',
            'font-family': 'system-ui, sans-serif',
            'font-weight': 'bold',
            'font-size': Math.max(10, r * 0.7),
            fill: 'rgba(255,255,255,0.9)',
          });
          letter.textContent = token.token_type === 'monster' ? 'M' : 'N';
          body.append(letter);
        }
      } else if (token.id === ownTokenId) {
        circle.setAttribute('stroke', 'rgba(255,255,255,0.9)');
        circle.setAttribute('stroke-width', '2');
      }
      nodes.push(body);

      // Full strength over the faded circle: the fade says "out of the fight", the glyph says
      // which kind of out, and at fight zoom a fade on its own is a guess.
      if (token.state !== 'alive') nodes.push(stateGlyph(token.x, token.y, r, token.state));

      if (pips && pips.length > 0) {
        nodes.push(pipsGroup(token.x, token.y, r, s, pips, pulsePhase()));
      }

      // Name label below circle
      nodes.push(outlinedText(
        token.name,
        {
          x: token.x, y: token.y + r + 3,
          'font-size': FONT_SIZE,
          'dominant-baseline': 'hanging',
          stroke: 'rgba(0,0,0,0.8)',
        },
        3
      ));
    }
    layer.replaceChildren(...nodes);
  }

  // Drag state
  //
  // `dragging` means "this layer has the gesture" and is set on the grab, because the held halo
  // has to appear when the token is picked up rather than when it first moves. Whether the token
  // actually *moved* is a separate question, and the one that decides between a tap and a drag.
  let dragging = false;
  let dragTokenId: string | null = null;
  /** Whether the press that took this token may also move it. A tap-only press may not. */
  let pressCanMove = false;
  let dragFrom: { x: number; y: number } | null = null;
  let hasMoved = false;
  let lastMoveTime = 0;
  const MOVE_INTERVAL = 1000 / 30;

  return {
    element: layer,

    addToken(token: TokenData) {
      tokens.set(token.id, { ...token });
      render();
    },
    removeToken(tokenId: string) {
      tokens.delete(tokenId);
      render();
    },
    renameToken(tokenId: string, name: string) {
      const t = tokens.get(tokenId);
      if (t) { t.name = name; render(); }
    },
    setTokenState(tokenId: string, state: Token['state']) {
      const t = tokens.get(tokenId);
      if (t) { t.state = state; render(); }
    },
    moveToken(tokenId: string, x: number, y: number) {
      const t = tokens.get(tokenId);
      if (t) { t.x = x; t.y = y; render(); }
    },
    enableDrag(tokenId: string, onMove: (x: number, y: number) => void) {
      ownTokenId = tokenId;
      onMoveCallback = onMove;
    },
    enableDragAll(onMove: (tokenId: string, x: number, y: number) => void) {
      dragAllMode = true;
      onMoveAnyCallback = onMove;
    },
    isDragging() { return dragging; },
    getToken(tokenId: string) { return tokens.get(tokenId) ?? null; },
    setDeclarations(byTarget: Map<string, TokenPip[]>) {
      declarations = byTarget;
      syncPulse();
      render();
    },
    setSelected(tokenId: string | null) {
      const next = tokenId !== null && tokens.has(tokenId) ? tokenId : null;
      if (next === selectedTokenId) return;
      selectedTokenId = next;
      render();
    },
    render,

    handlePointerDown(ev: PointerEvent) {
      const hit = tokenAtPoint(screenToImage(ev.clientX, ev.clientY));
      if (!hit) return;
      // Whether this press may *move* the token is a separate question from whether this layer
      // answers the press at all. A player taps a monster to open its menu and may not drag it, so
      // the press is taken and the movement is not (#72).
      const canMove = dragAllMode || hit.id === ownTokenId;
      if (!canMove && !options?.onTapToken) return;
      dragging = true;
      dragTokenId = hit.id;
      pressCanMove = canMove;
      dragFrom = { x: ev.clientX, y: ev.clientY };
      hasMoved = false;
      if (canMove) render(); // The halo has to appear on the grab, not on the first movement.
    },

    handlePointerMove(ev: PointerEvent) {
      if (!dragging || !dragTokenId) return;
      // Below the threshold the token holds still and nothing goes on the wire, so a press that
      // ends up being a tap has moved nothing and remembered nothing.
      if (!hasMoved) {
        if (!dragFrom || !hasDragged(dragFrom, { x: ev.clientX, y: ev.clientY })) return;
        hasMoved = true;
      }
      // Recorded even when the token cannot follow: the press has travelled, so it is no longer a
      // tap, and lifting it must not open a menu the finger has already left.
      if (!pressCanMove) return;
      const pos = screenToImage(ev.clientX, ev.clientY);
      const token = tokens.get(dragTokenId);
      if (!token) return;
      token.x = pos.x;
      token.y = pos.y;
      render();
      const now = Date.now();
      if (now - lastMoveTime >= MOVE_INTERVAL) {
        if (dragAllMode && onMoveAnyCallback) {
          onMoveAnyCallback(dragTokenId, pos.x, pos.y);
        } else if (onMoveCallback) {
          onMoveCallback(pos.x, pos.y);
        }
        lastMoveTime = now;
      }
    },

    handlePointerUp() {
      if (!dragging || !dragTokenId) return;
      const token = tokens.get(dragTokenId);
      const tokenId = dragTokenId;
      const moved = hasMoved;
      const couldMove = pressCanMove;
      dragging = false;
      dragFrom = null;
      hasMoved = false;
      dragTokenId = null;
      pressCanMove = false;
      render();

      if (!moved) {
        options?.onTapToken?.(tokenId);
        return;
      }

      if (token && couldMove) {
        if (dragAllMode && onMoveAnyCallback) {
          onMoveAnyCallback(tokenId, token.x, token.y);
        } else if (onMoveCallback) {
          onMoveCallback(token.x, token.y);
        }
      }
    },

    clear() {
      tokens.clear();
      if (pulseFrame !== null) { cancelAnimationFrame(pulseFrame); pulseFrame = null; }
      dragging = false;
      dragTokenId = null;
      dragFrom = null;
      hasMoved = false;
      pressCanMove = false;
      selectedTokenId = null;
      render();
    },
  };
}
