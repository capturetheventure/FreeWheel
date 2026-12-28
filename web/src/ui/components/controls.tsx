import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Tone } from '../devices';
import { formatPlain } from '../format';
import { Icon } from './icons';

/**
 * After a click or tap, give the keyboard back to the shortcuts. Otherwise the
 * next press of the space bar would repeat that button instead of pausing.
 */
function letGo(event: MouseEvent): void {
  if (event.detail > 0) (event.currentTarget as HTMLElement).blur();
}

export function Button({
  kind = 'plain',
  onPress,
  children,
  shortcut,
  class: extra = '',
  ...rest
}: {
  kind?: 'primary' | 'plain' | 'quiet' | 'danger';
  onPress?: () => void;
  children: ComponentChildren;
  shortcut?: string;
  class?: string;
  type?: 'button' | 'submit';
  disabled?: boolean;
  autoFocus?: boolean;
  'aria-label'?: string;
  'aria-pressed'?: boolean;
}) {
  const { autoFocus, ...attributes } = rest;
  const element = useRef<HTMLButtonElement>(null);
  // Before the first paint: later, it would take the focus away from where a
  // quick key press has already moved it.
  useLayoutEffect(() => {
    if (autoFocus) element.current?.focus({ preventScroll: true });
  }, []);
  return (
    <button
      type="button"
      {...attributes}
      ref={element}
      class={`button button-${kind} ${extra}`}
      onClick={(event) => {
        letGo(event);
        onPress?.();
      }}
      onKeyDown={(event) => {
        // A key held down would press the next screen's button as well.
        if (event.repeat) event.preventDefault();
      }}
    >
      {children}
      {shortcut && <kbd>{shortcut}</kbd>}
    </button>
  );
}

/** Something to choose for the ride: what it is, and what is chosen. Pressed as a whole. */
export function Tile({
  name,
  detail,
  tone = 'none',
  picture,
  shortcut,
  onPress,
  children,
}: {
  name: string;
  detail: ComponentChildren;
  tone?: Tone;
  picture?: ComponentChildren;
  shortcut: string;
  onPress: () => void;
  children: ComponentChildren;
}) {
  return (
    <Button class="tile" onPress={onPress} shortcut={shortcut}>
      <span class="tile-name">{name}</span>
      <span class="tile-value">{children}</span>
      <span class="tile-detail" data-tone={tone}>
        {detail}
      </span>
      {picture}
    </Button>
  );
}

const HOLD_DELAY_MS = 450;
const HOLD_PERIOD_MS = 110;

/** Steps once per press and keeps stepping while held. */
function StepButton({
  icon,
  label,
  disabled = false,
  onStep,
}: {
  icon: 'plus' | 'minus';
  label: string;
  disabled?: boolean;
  onStep: () => void;
}) {
  const step = useRef(onStep);
  step.current = onStep;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const release = () => clearTimeout(timer.current);
  const repeat = () => {
    step.current();
    timer.current = setTimeout(repeat, HOLD_PERIOD_MS);
  };
  useEffect(() => release, []);
  useEffect(() => {
    if (disabled) release();
  }, [disabled]);
  return (
    <button
      type="button"
      class="step"
      aria-label={label}
      disabled={disabled}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        release();
        step.current();
        timer.current = setTimeout(repeat, HOLD_DELAY_MS);
      }}
      onPointerUp={release}
      onPointerLeave={release}
      onPointerCancel={release}
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => {
        letGo(event);
        if (event.detail === 0) step.current(); // from the keyboard: no pointer came before
      }}
    >
      <Icon name={icon} />
    </button>
  );
}

export function Stepper({
  name,
  children,
  onStep,
  disabled = false,
}: {
  name: string;
  children: ComponentChildren;
  onStep: (direction: 1 | -1) => void;
  disabled?: boolean;
}) {
  return (
    <div class="stepper" role="group" aria-label={name}>
      <StepButton icon="minus" label="Less" disabled={disabled} onStep={() => onStep(-1)} />
      <span class="stepper-value">{children}</span>
      <StepButton icon="plus" label="More" disabled={disabled} onStep={() => onStep(1)} />
    </div>
  );
}

/** A number to type or to step. Accepts a decimal comma. */
export function NumberField({
  name,
  unit,
  value,
  step,
  min,
  max,
  onChange,
}: {
  name: string;
  unit: string;
  value: number;
  step: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? formatPlain(value);
  const typed = Number(text.replace(',', '.'));
  const valid = text.trim() !== '' && typed >= min && typed <= max;
  useLayoutEffect(() => {
    // The browser then refuses to submit the form and says why.
    input.current?.setCustomValidity(valid ? '' : `Between ${min} and ${max} ${unit}`);
  }, [valid]);

  const stepBy = (direction: number) => {
    setDraft(null);
    const next = Math.round((value + direction * step) * 10) / 10;
    onChange(Math.min(Math.max(next, min), max));
  };
  return (
    <label class="field">
      <span class="field-name">{name}</span>
      <span class="stepper">
        <StepButton icon="minus" label={`${name}: less`} onStep={() => stepBy(-1)} />
        <span class="stepper-value">
          <input
            ref={input}
            inputMode="decimal"
            autocomplete="off"
            aria-label={`${name} in ${unit}`}
            size={5}
            value={text}
            onFocus={(event) => event.currentTarget.select()}
            onInput={(event) => {
              const next = event.currentTarget.value;
              setDraft(next);
              const number = Number(next.replace(',', '.'));
              if (next.trim() !== '' && number >= min && number <= max) onChange(number);
            }}
            onBlur={() => {
              if (valid) setDraft(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
              event.preventDefault();
              stepBy(event.key === 'ArrowUp' ? 1 : -1);
            }}
          />
          <span class="unit">{unit}</span>
        </span>
        <StepButton icon="plus" label={`${name}: more`} onStep={() => stepBy(1)} />
      </span>
    </label>
  );
}

/** A native modal dialog: it traps focus, closes on Escape and gives focus back. */
export function Dialog({
  class: extra,
  title,
  onClose,
  children,
}: {
  class: string;
  title: string;
  onClose: () => void;
  children: ComponentChildren;
}) {
  const element = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = element.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={element}
      class={`dialog ${extra}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose(); // the backdrop
      }}
    >
      {children}
    </dialog>
  );
}
