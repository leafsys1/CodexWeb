import { Fragment, type ReactNode } from 'react';
import { Popover } from '../../components/Popover';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import type { AgyConfig } from './api';

type FlatValue = { name: string; value: string };

function flattenOptions(opt: AgyConfig): FlatValue[] {
  const out: FlatValue[] = [];
  for (const item of opt.options) {
    if ('options' in item) out.push(...item.options);
    else out.push(item);
  }
  return out;
}

function currentLabel(opt: AgyConfig | undefined): string {
  if (!opt) return '';
  const flat = flattenOptions(opt);
  return flat.find(item => item.value === opt.currentValue)?.name ?? opt.currentValue ?? opt.name;
}

/**
 * Unified model, thinking, and mode selector for Antigravity, matching Codex's ModelPicker.
 * Replaces multiple native <select> boxes with one clean pill + segmented popover.
 */
export function AgyConfigPicker({
  options,
  disabled,
  onChange,
  footer,
}: {
  options: AgyConfig[];
  disabled: boolean;
  onChange: (configId: string, value: string) => void;
  footer?: ReactNode;
}) {
  const { t } = useI18n();
  if (!options.length) return null;

  const modelOpt = options.find(o => o.category === 'model' || o.id === 'model') ?? options[0]!;
  const otherOpts = options.filter(o => o !== modelOpt);
  const effortOpt = otherOpts.find(o => /effort|think|reason/i.test(`${o.category ?? ''} ${o.id} ${o.name}`)) ?? otherOpts[0];

  const modelName = currentLabel(modelOpt);
  const effortName = effortOpt ? currentLabel(effortOpt) : '';

  const trigger = (
    <>
      <span className="picker-model">{modelName}</span>
      {effortName ? <span className="picker-effort">{effortName}</span> : null}
      <Icon name="chevronDown" size={13} />
    </>
  );

  return (
    <Popover
      trigger={trigger}
      label={modelOpt.name || t('picker.label')}
      className={`picker agy-config-picker${disabled ? ' disabled' : ''}`}
      placement="top"
    >
      {(close) => (
        <div className="picker-body">
          <div className="picker-section">{modelOpt.name || t('picker.model')}</div>
          <ul className="picker-models" role="listbox" aria-label={modelOpt.name || t('picker.model')}>
            {modelOpt.options.map((entry) => {
              if ('options' in entry) {
                return (
                  <Fragment key={entry.name}>
                    <li className="picker-group-label" role="presentation">{entry.name}</li>
                    {entry.options.map(item => {
                      const selected = item.value === modelOpt.currentValue;
                      return (
                        <li key={item.value}>
                          <button
                            type="button"
                            role="option"
                            aria-selected={selected}
                            disabled={disabled}
                            onClick={() => {
                              if (!selected) onChange(modelOpt.id, item.value);
                              close();
                            }}
                          >
                            <span className="picker-row">
                              <span className="picker-name">{item.name}</span>
                              {selected ? <Icon name="check" size={15} className="picker-check" /> : null}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </Fragment>
                );
              }
              const selected = entry.value === modelOpt.currentValue;
              return (
                <li key={entry.value}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={disabled}
                    onClick={() => {
                      if (!selected) onChange(modelOpt.id, entry.value);
                      close();
                    }}
                  >
                    <span className="picker-row">
                      <span className="picker-name">{entry.name}</span>
                      {selected ? <Icon name="check" size={15} className="picker-check" /> : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {otherOpts.map(opt => {
            const flat = flattenOptions(opt);
            if (!flat.length) return null;
            return (
              <Fragment key={opt.id}>
                <div className="picker-section">{opt.name}</div>
                <div className="seg-ctl wrap" role="radiogroup" aria-label={opt.name}>
                  {flat.map(item => (
                    <button
                      key={item.value}
                      type="button"
                      role="radio"
                      aria-checked={opt.currentValue === item.value}
                      disabled={disabled}
                      onClick={() => {
                        if (opt.currentValue !== item.value) onChange(opt.id, item.value);
                      }}
                    >
                      {item.name}
                    </button>
                  ))}
                </div>
              </Fragment>
            );
          })}
          {footer ? <div className="picker-footer-slot">{footer}</div> : null}
        </div>
      )}
    </Popover>
  );
}
