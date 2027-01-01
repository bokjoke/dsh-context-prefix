/**
 * Context Prefix — browser half.
 *
 * Registers a native panel on the bundle settings page. The textarea is a
 * local draft; saving writes the volatile `prefix` field through the official
 * `configForms` service, so there is no custom RPC endpoint or credential.
 */
window.__ModuleLoader__.load({
  id: 'dsh-context-prefix',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'dsh-context-prefix';
    const ROW_ID = 'context-prefix';
    const BUNDLE = 'dsh-context-prefix';
    const INPUT_ID = 'dsh-context-prefix-input';
    const HINT_ID = 'dsh-context-prefix-hint';

    const LOCALES = {
      en: {
        label: 'Message prefix',
        placeholder: 'Enter a prefix, for example: Always answer in concise Chinese.',
        hint: 'The prefix is added to the beginning of user messages in outgoing model requests only. It does not appear in the composer, chat bubbles, or session history.',
        save: 'Save',
        saving: 'Saving…',
        saved: 'Saved',
        discard: 'Discard',
        failed: 'Could not save. Please try again.',
        loading: 'Loading settings…',
        unavailable: 'Settings are unavailable. Make sure the plugin is enabled.',
        readonly: 'This setting is read-only in the current profile.',
        unsaved: 'Unsaved changes',
      },
      zh: {
        label: '消息前缀',
        placeholder: '请输入前缀，例如：请始终使用简体中文回答。',
        hint: '前缀只会在发送给模型的请求中加在用户消息的开头，不会显示在输入框、对话气泡或会话记录中。',
        save: '保存',
        saving: '保存中…',
        saved: '已保存',
        discard: '放弃更改',
        failed: '保存失败，请重试。',
        loading: '正在加载设置…',
        unavailable: '设置暂不可用，请确认插件已启用。',
        readonly: '当前配置为只读，无法在此修改。',
        unsaved: '有未保存的更改',
      },
    };

    const EMPTY_SNAPSHOT = Object.freeze({
      status: 'unavailable',
      value: undefined,
      writable: false,
    });

    // Hand-written styles use only public --dsw-alias-* / --dsw-radius-* tokens
    // so the panel follows the active light/dark theme.
    const S = {
      box: {
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '8px 0 12px',
        maxWidth: 720,
      },
      label: {
        fontSize: 13,
        lineHeight: '20px',
        fontWeight: 500,
        color: 'var(--dsw-alias-label-primary)',
      },
      area: {
        width: '100%',
        boxSizing: 'border-box',
        minHeight: 96,
        padding: '8px 12px',
        border: '0.5px solid var(--dsw-alias-border-l4)',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-layer-3)',
        color: 'var(--dsw-alias-label-primary)',
        fontFamily: 'inherit',
        fontSize: 'inherit',
        lineHeight: 1.6,
        resize: 'vertical',
        outlineOffset: 1,
      },
      hint: {
        margin: 0,
        fontSize: 13,
        lineHeight: '20px',
        color: 'var(--dsw-alias-label-secondary)',
      },
      row: {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
        marginTop: 2,
      },
      primary: {
        height: 36,
        padding: '0 16px',
        border: 'none',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-button-primary-fill)',
        color: 'var(--dsw-alias-label-primary-foreground)',
        fontFamily: 'inherit',
        fontSize: 14,
        lineHeight: '22px',
        cursor: 'pointer',
      },
      secondary: {
        height: 36,
        padding: '0 14px',
        border: '0.5px solid var(--dsw-alias-border-l4)',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary)',
        fontFamily: 'inherit',
        fontSize: 14,
        lineHeight: '22px',
        cursor: 'pointer',
      },
      disabled: {
        opacity: 0.4,
        cursor: 'not-allowed',
      },
      status: {
        fontSize: 13,
        lineHeight: '20px',
        color: 'var(--dsw-alias-label-secondary)',
      },
      error: {
        fontSize: 13,
        lineHeight: '20px',
        color: 'var(--dsw-alias-state-error-primary)',
      },
    };

    let form = null;

    function getT(props) {
      if (typeof props.t === 'function') return props.t;
      const fallback = LOCALES.zh;
      return (key) => fallback[key] ?? key;
    }

    function ConfigPanel(props) {
      const t = getT(props);

      const subscribe = React.useCallback((listener) => {
        return form ? form.subscribe(listener) : () => {};
      }, []);
      const getSnapshot = React.useCallback(() => {
        return form ? form.getSnapshot() : EMPTY_SNAPSHOT;
      }, []);
      const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

      // `null` means "follow the saved value". A string is an unsaved local
      // draft, preserved exactly (no trimming) until saved or discarded.
      const [draft, setDraft] = React.useState(null);
      // idle | saving | saved | failed
      const [phase, setPhase] = React.useState('idle');

      if (snapshot.status === 'loading') {
        return h('p', { role: 'status', style: S.hint }, t('loading'));
      }
      if (snapshot.status !== 'ready' || !snapshot.value) {
        return h('p', { role: 'status', style: S.hint }, t('unavailable'));
      }

      const saved =
        typeof snapshot.value.prefix === 'string' ? snapshot.value.prefix : '';
      const value = draft === null ? saved : draft;
      const dirty = draft !== null && draft !== saved;
      const saving = phase === 'saving';
      const writable = snapshot.writable === true && snapshot.status === 'ready';
      const locked = !writable || saving;
      const saveDisabled = locked || !dirty;

      const save = async () => {
        if (!form || saveDisabled) return;
        setPhase('saving');
        try {
          const ok = await form.set('prefix', value);
          if (ok) {
            setDraft(null);
            setPhase('saved');
          } else {
            setPhase('failed');
          }
        } catch {
          setPhase('failed');
        }
      };

      const discard = () => {
        setDraft(null);
        setPhase('idle');
      };

      return h(
        'div',
        { style: S.box },
        h('label', { htmlFor: INPUT_ID, style: S.label }, t('label')),
        h('textarea', {
          id: INPUT_ID,
          rows: 4,
          value,
          disabled: locked,
          readOnly: locked,
          placeholder: t('placeholder'),
          spellCheck: false,
          autoComplete: 'off',
          'aria-describedby': HINT_ID,
          style: { ...S.area, ...(locked ? S.disabled : null) },
          onChange: (event) => {
            setDraft(event.target.value);
            setPhase('idle');
          },
          onKeyDown: (event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
              event.preventDefault();
              void save();
            }
          },
        }),
        h('p', { id: HINT_ID, style: S.hint }, t('hint')),
        h(
          'div',
          { style: S.row },
          h(
            'button',
            {
              type: 'button',
              onClick: () => {
                void save();
              },
              disabled: saveDisabled,
              style: { ...S.primary, ...(saveDisabled ? S.disabled : null) },
            },
            saving ? t('saving') : t('save'),
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: discard,
              disabled: saving || !dirty,
              style: {
                ...S.secondary,
                ...(saving || !dirty ? S.disabled : null),
              },
            },
            t('discard'),
          ),
          phase === 'saved' && !dirty
            ? h('span', { role: 'status', style: S.status }, t('saved'))
            : null,
          phase === 'failed'
            ? h('span', { role: 'alert', style: S.error }, t('failed'))
            : null,
          dirty && phase === 'idle'
            ? h('span', { style: S.status }, t('unsaved'))
            : null,
          !writable ? h('span', { style: S.status }, t('readonly')) : null,
        ),
      );
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() =>
          ctx.locale.register(NS, {
            en: LOCALES.en,
            zh: LOCALES.zh,
          }),
        );

        form = ctx.configForms.get(ROW_ID) ?? null;

        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            {
              name: 'plugins.bundle.config',
              key: BUNDLE,
              locale: NS,
            },
            ConfigPanel,
          ),
        );
      },
    };
  },
});
