import { useEffect, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { Bdi } from '@/src/components/Bdi'
import { Button } from '@/src/components/primitives/Button'
import { ChartCard } from '@/src/components/primitives/ChartCard'
import { ConfirmDialog } from '@/src/components/primitives/ConfirmDialog'
import { DataTable, type Column } from '@/src/components/primitives/DataTable'
import { DatePicker } from '@/src/components/primitives/DatePicker'
import { NumberField, numberFieldError, parseNumberField, sanitizeNumber, type NumberFieldMode } from '@/src/components/primitives/NumberField'
import { QRScanner } from '@/src/components/primitives/QRScanner'
import { RequirePermission, RoleGate } from '@/src/components/primitives/RoleGate'
import { Select, type Option } from '@/src/components/primitives/Select'
import { StatCard } from '@/src/components/primitives/StatCard'
import { SyncBadge } from '@/src/components/primitives/SyncBadge'
import { COPY } from '@/src/lib/i18n'
import { ClientError } from '@/src/lib/errors'
import { isoDateShift, isoDateToday } from '@/src/lib/format'
import { useSession } from '@/src/hooks/useSession'
import { installRuntime, jsonResponse, MockServer, teardownRuntime } from './mock-server'
import { loginResponse, OWNER_USER, renderWithProviders } from './render'

/**
 * PLAN §9 F1 exit gate: every shared primitive is rendered and its RTL / a11y /
 * state contract asserted once, here, instead of implicitly through screens.
 */

function testError(code = 'SERVER'): ClientError {
  return new ClientError({
    code,
    message: 'رسالة من السيرفر',
    status: code === 'NETWORK_UNAVAILABLE' ? 0 : 500,
    retryable: true,
    correlationId: 'corr-1',
  })
}

describe('NumberField', () => {
  function Harness({ mode }: { mode: NumberFieldMode }): React.JSX.Element {
    const [value, setValue] = useState('')
    return (
      <>
        <NumberField
          id="nf"
          label="القيمة"
          mode={mode}
          value={value}
          onValueChange={setValue}
          unit={mode === 'money' ? COPY.common.egp : null}
        />
        <p data-testid="parsed">{`${value}|${String(parseNumberField(mode, value))}`}</p>
      </>
    )
  }

  it('keeps integers through sanitize and parse', () => {
    expect(sanitizeNumber('money', '١٢٤٥٫٦٧')).toBe('1245.67')
    expect(sanitizeNumber('money', '1.2345')).toBe('1.23')
    expect(sanitizeNumber('weight', '1.2345')).toBe('1.234')
    expect(sanitizeNumber('count', '12.7')).toBe('12')
    expect(sanitizeNumber('money', '12,345')).toBe('12345')
    expect(sanitizeNumber('money', 'abc')).toBe('')

    expect(parseNumberField('money', '12.5')).toBe(1250)
    expect(parseNumberField('money', '١٢٫٥')).toBeNull()
    expect(parseNumberField('weight', '2.5')).toBe(2500)
    expect(parseNumberField('weight', '0.001')).toBe(1)
    expect(parseNumberField('count', '40')).toBe(40)
    expect(parseNumberField('count', '40.5')).toBeNull()
    expect(parseNumberField('money', '')).toBeNull()

    expect(numberFieldError('money', '')).toBeNull()
    expect(numberFieldError('money', '1.')).toBeNull()
    expect(numberFieldError('weight', '1.2345')).toBe(COPY.fields.errWeight)
    expect(numberFieldError('count', 'x')).toBe(COPY.fields.errCount)
  })

  it('accepts Arabic-Indic typing, shows a half-typed amount as valid, and hands over an integer', async () => {
    const user = userEvent.setup()
    render(<Harness mode="money" />)
    const input = screen.getByLabelText('القيمة')

    await user.type(input, '١٢٫٥')
    expect(input).toHaveValue('12.5')
    expect(input).toHaveAttribute('dir', 'ltr')
    expect(input).toHaveAttribute('inputmode', 'decimal')
    expect(input).not.toBeInvalid()
    expect(screen.getByTestId('parsed')).toHaveTextContent('12.5|1250')

    await user.type(input, '٩٩')
    expect(input).toHaveValue('12.59')
    expect(screen.getByTestId('parsed')).toHaveTextContent('12.59|1259')
  })

  it('announces an error against the input it belongs to', () => {
    render(
      <NumberField id="nf2" label="الوزن" mode="weight" value="1.2345" onValueChange={() => undefined} error={COPY.fields.errWeight} required />,
    )
    const input = screen.getByLabelText(/^الوزن/)
    expect(input).toBeInvalid()
    expect(input).toHaveAttribute('aria-describedby', 'nf2-error')
    expect(screen.getByRole('alert')).toHaveTextContent(COPY.fields.errWeight)
  })
})

describe('DatePicker', () => {
  function Harness({ initial = null }: { initial?: string | null }): React.JSX.Element {
    const [value, setValue] = useState<string | null>(initial)
    return (
      <>
        <DatePicker id="dp" label="التاريخ" value={value} onValueChange={setValue} />
        <p data-testid="iso">{value ?? '—'}</p>
      </>
    )
  }

  it('prefills today in Cairo and emits an ISO business date', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const today = isoDateToday()

    // The `<option value>` is the bare number (`DatePicker` builds days with `optionList`, no
    // padding); only the emitted ISO is zero-padded. Asserting `today.slice(8, 10)` here reads as
    // "01" on the 1st–9th of a month and passes by luck the rest of the month — this test went red
    // on 2026-11-01 for exactly that reason, on an unchanged component.
    expect(screen.getByRole('combobox', { name: COPY.fields.day })).toHaveValue(
      String(Number(today.slice(8, 10))),
    )
    expect(screen.getByRole('combobox', { name: COPY.fields.month })).toHaveValue(String(Number(today.slice(5, 7))))
    expect(screen.getByRole('combobox', { name: COPY.fields.year })).toHaveValue(today.slice(0, 4))

    await user.selectOptions(screen.getByRole('combobox', { name: COPY.fields.year }), '2024')
    expect(screen.getByTestId('iso')).toHaveTextContent(`${'2024'}-${today.slice(5, 7)}-${today.slice(8, 10)}`)
  })

  it('lists next year so a planned batch is reachable', () => {
    render(<Harness />)
    const years = screen.getByRole('combobox', { name: COPY.fields.year })
    expect(within(years).getByRole('option', { name: String(Number(isoDateToday().slice(0, 4)) + 1) })).toBeInTheDocument()
  })

  it('clamps the day when the picked month is shorter', async () => {
    const user = userEvent.setup()
    render(<Harness initial="2026-01-31" />)
    expect(screen.getByTestId('iso')).toHaveTextContent('2026-01-31')

    await user.selectOptions(screen.getByRole('combobox', { name: COPY.fields.month }), '2')
    expect(screen.getByTestId('iso')).toHaveTextContent('2026-02-28')

    await user.selectOptions(screen.getByRole('combobox', { name: COPY.fields.year }), '2024')
    expect(screen.getByTestId('iso')).toHaveTextContent('2024-02-28')
  })

  it('offers one-tap yesterday and today chips', async () => {
    const user = userEvent.setup()
    render(<Harness initial="2020-05-05" />)

    await user.click(screen.getByRole('button', { name: COPY.common.yesterday }))
    expect(screen.getByTestId('iso')).toHaveTextContent(isoDateShift(-1))

    await user.click(screen.getByRole('button', { name: COPY.common.today }))
    expect(screen.getByTestId('iso')).toHaveTextContent(isoDateToday())
  })
})

describe('Select', () => {
  const short: Option[] = [
    { value: 'a', label: 'أ' },
    { value: 'b', label: 'ب' },
    { value: 'c', label: 'ج' },
  ]
  const long: Option[] = Array.from({ length: 12 }, (_, index) => ({
    value: `o${index}`,
    label: `صنف ${index}`,
    disabled: index === 11,
  }))

  it('stays a native select for eight options or fewer', async () => {
    const onChange = vi.fn()
    render(<Select label="الصنف" value="a" options={short} onChange={onChange} />)
    const box = screen.getByRole('combobox', { name: 'الصنف' })
    await userEvent.setup().selectOptions(box, 'b')
    expect(onChange).toHaveBeenCalledWith('b')
  })

  it('becomes a search-filtered listbox past eight options', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<Select label="المخزن" value="" options={long} onChange={onChange} placeholder="اختار صنف" />)

    await user.click(screen.getByRole('button', { name: 'المخزن' }))
    const listbox = screen.getByRole('listbox')
    expect(within(listbox).getAllByRole('option')).toHaveLength(12)

    await user.type(screen.getByRole('textbox', { name: COPY.common.search }), 'صنف 7')
    const options = within(listbox).getAllByRole('option')
    expect(options).toHaveLength(1)
    expect(options[0]).toHaveTextContent('صنف 7')

    await user.click(within(listbox).getByRole('option', { name: 'صنف 7' }))
    expect(onChange).toHaveBeenCalledWith('o7')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('refuses a disabled option', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<Select label="العميل" value="" options={long} onChange={onChange} placeholder="اختار عميل" />)
    await user.click(screen.getByRole('button', { name: 'العميل' }))
    const listbox = screen.getByRole('listbox')
    expect(within(listbox).getByRole('option', { name: 'صنف 11' })).toBeDisabled()
    await user.click(within(listbox).getByRole('option', { name: 'صنف 11' }))
    expect(onChange).not.toHaveBeenCalled()
    await user.click(within(listbox).getByRole('option', { name: 'صنف 3' }))
    expect(onChange).toHaveBeenCalledWith('o3')
  })

  it('drives the listbox from the keyboard and returns focus on Escape', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<Select label="المخازن" value="" options={long} onChange={onChange} placeholder="اختار مخزن" />)
    const trigger = screen.getByRole('button', { name: 'المخازن' })

    // ArrowDown opens from the trigger; focus sits in the search field.
    await trigger.focus()
    await user.keyboard('{ArrowDown}')
    const input = screen.getByRole('textbox', { name: COPY.common.search })
    expect(screen.queryByRole('listbox')).not.toBeNull()

    // Arrow keys walk the highlight from the input; Enter picks it.
    await user.type(input, '{ArrowDown}{ArrowDown}{Enter}')
    expect(onChange).toHaveBeenCalledWith('o2')
    expect(screen.queryByRole('listbox')).toBeNull()

    // Reopen with ArrowUp: focus hands to the search field, then arrows walk
    // the option buttons and Escape returns focus to the trigger.
    await trigger.focus()
    await user.keyboard('{ArrowUp}')
    expect(screen.queryByRole('listbox')).not.toBeNull()
    expect(screen.getByRole('textbox', { name: COPY.common.search })).toHaveFocus()
    const first = within(screen.getByRole('listbox')).getByRole('option', { name: 'صنف 0' })
    const second = within(screen.getByRole('listbox')).getByRole('option', { name: 'صنف 1' })
    await first.focus()
    await user.keyboard('{ArrowDown}')
    expect(second).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(trigger).toHaveFocus()
  })
})

interface Row {
  id: string
  name: string
  piastres: number
}

describe('DataTable', () => {
  const rows: Row[] = [
    { id: '1', name: 'فطر', piastres: 120000 },
    { id: '2', name: 'كمأ', piastres: 4500 },
  ]
  const columns: Column<Row>[] = [
    { key: 'name', header: 'الصنف', cell: (row) => row.name },
    { key: 'money', header: 'القيمة', align: 'end', cell: (row) => <Bdi>{row.piastres}</Bdi> },
  ]
  const base = { caption: 'الأصناف', columns, rowKey: (row: Row) => row.id, onRetry: () => undefined }

  it('shows five skeleton rows while loading, then the rows', async () => {
    const { rerender } = render(<DataTable {...base} rows={[]} loading />)
    expect(document.querySelectorAll('.animate-shimmer')).toHaveLength(5)
    expect(screen.getByText(COPY.common.loading)).toBeInTheDocument()

    rerender(<DataTable {...base} rows={rows} />)
    const table = screen.getByRole('table', { name: 'الأصناف' })
    expect(within(table).getAllByRole('row')).toHaveLength(3)
    expect(within(table).getByRole('columnheader', { name: 'القيمة' })).toHaveClass('text-end')
    expect(within(table).getByText('فطر')).toBeInTheDocument()
    // FE-5: no client-computed total anywhere in the shell.
    expect(within(table).queryByText(/sum|إجمالي/i)).toBeNull()
  })

  it('says out loud when the rows on screen came from the cache', () => {
    render(<DataTable {...base} rows={rows} offline />)
    expect(screen.getByText(COPY.common.offlineCached)).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'الأصناف' })).toBeInTheDocument()
  })

  it('retries on demand', async () => {
    const onRetry = vi.fn()
    render(<DataTable caption="الأصناف" columns={columns} rows={rows} rowKey={base.rowKey} onRetry={onRetry} error={testError()} />)
    await userEvent.setup().click(screen.getByRole('button', { name: COPY.common.retry }))
    expect(onRetry).toHaveBeenCalled()
  })

  it('separates an empty list from an error and says end-of-list only when true', () => {
    const { rerender } = render(<DataTable {...base} rows={[]} />)
    expect(screen.getByText(COPY.common.noResults)).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()

    rerender(<DataTable {...base} rows={rows} hasNext={false} />)
    expect(screen.getByText(COPY.common.endOfList)).toBeInTheDocument()
  })

  it('loads the next cursor page instead of pretending the list is complete', async () => {
    const onLoadMore = vi.fn()
    render(<DataTable {...base} rows={rows} hasNext pendingKeys={new Set(['1'])} onLoadMore={onLoadMore} />)
    expect(screen.getAllByText(COPY.sync.pendingCount).length).toBeGreaterThan(0)
    await userEvent.setup().click(screen.getByRole('button', { name: COPY.fields.loadMore }))
    expect(onLoadMore).toHaveBeenCalled()
  })
})

describe('ConfirmDialog', () => {
  function Harness({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }): React.JSX.Element {
    const [open, setOpen] = useState(false)
    return (
      <>
        <Button onClick={() => setOpen(true)}>افتح التأكيد</Button>
        <ConfirmDialog
          open={open}
          title="تأكيد الحذف"
          body={<p>هيتم حذف السطر ده.</p>}
          confirmLabel="حذف"
          destructive
          onConfirm={onConfirm}
          onCancel={() => {
            setOpen(false)
            onCancel()
          }}
        />
      </>
    )
  }

  it('stays out of the tree until opened, traps focus and closes on Escape', async () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const user = userEvent.setup()
    render(<Harness onConfirm={onConfirm} onCancel={onCancel} />)

    expect(screen.queryByRole('dialog')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'افتح التأكيد' }))

    const dialog = screen.getByRole('dialog', { name: 'تأكيد الحذف' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog.closest('[dir="rtl"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'حذف' })).toHaveFocus()

    await user.tab()
    expect(screen.getByRole('button', { name: COPY.common.cancel })).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: 'حذف' })).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(onCancel).toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('confirms on click and keeps the danger tone on the destructive action', async () => {
    const onConfirm = vi.fn()
    const user = userEvent.setup()
    render(
      <ConfirmDialog open title="إقفال الجلسة" confirmLabel="قفل" onConfirm={onConfirm} onCancel={() => undefined} />,
    )
    await user.click(screen.getByRole('button', { name: 'قفل' }))
    expect(onConfirm).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: COPY.common.cancel })).toBeInTheDocument()
  })
})

describe('ChartCard', () => {
  const windows = [
    { value: '24h', label: '24 ساعة' },
    { value: '7d', label: '7 أيام' },
  ]

  it('renders one of five states and never a bare axis', () => {
    const { rerender } = render(
      <ChartCard title="الحرارة" status="loading" onRetry={() => undefined} windows={null} />,
    )
    expect(document.querySelectorAll('.animate-shimmer')).toHaveLength(12)

    rerender(<ChartCard title="الحرارة" status="error" error={testError()} onRetry={() => undefined} windows={null} />)
    expect(screen.getByText(COPY.states.errorGeneric)).toBeInTheDocument()

    rerender(<ChartCard title="الحرارة" status="empty" onRetry={() => undefined} windows={null} />)
    expect(screen.getByText(COPY.chamber.noReadings)).toBeInTheDocument()

    rerender(
      <ChartCard title="الحرارة" status="success" onRetry={() => undefined} windows={null}>
        <p>the lazy plot</p>
      </ChartCard>,
    )
    expect(screen.getByText('the lazy plot')).toBeInTheDocument()
  })

  it('keeps the window chips as a labelled toggle group', async () => {
    const onWindowChange = vi.fn()
    render(
      <ChartCard
        title="الرطوبة"
        status="success"
        windows={windows}
        activeWindow="7d"
        onWindowChange={onWindowChange}
        onRetry={() => undefined}
      >
        <p>plot</p>
      </ChartCard>,
    )
    const group = screen.getByRole('group', { name: COPY.chamber.chartTab })
    expect(within(group).getByRole('button', { name: '7 أيام' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.setup().click(within(group).getByRole('button', { name: '24 ساعة' }))
    expect(onWindowChange).toHaveBeenCalledWith('24h')
  })
})

describe('QRScanner', () => {
  it('says so when the camera is missing and always keeps the typed path', async () => {
    const onCode = vi.fn()
    const user = userEvent.setup()
    render(<QRScanner onCode={onCode} />)

    await user.click(screen.getByRole('button', { name: COPY.qr.scan }))
    expect(await screen.findByRole('status')).toHaveTextContent(COPY.qr.cameraUnsupported)

    const code = screen.getByLabelText(COPY.qr.manualCode)
    expect(code).toHaveAttribute('dir', 'ltr')
    const submit = screen.getByRole('button', { name: COPY.qr.go })
    expect(submit).toBeDisabled()

    await user.type(code, 'ch-01')
    expect(code).toHaveValue('CH-01')
    await user.click(screen.getByRole('button', { name: COPY.qr.go }))
    expect(onCode).toHaveBeenCalledWith('CH-01')
  })
})

describe('permission gating', () => {
  beforeEach(() => {
    teardownRuntime()
  })

  it('does not render a block the locked session has no permission for', () => {
    installRuntime('gate-denied', new MockServer())
    renderWithProviders(
      <RoleGate permission="reports.financial" fallback={<p>gated-off</p>}>
        <p>gated-on</p>
      </RoleGate>,
    )
    expect(screen.getByText('gated-off')).toBeInTheDocument()
    expect(screen.queryByText('gated-on')).toBeNull()
  })

  it('renders it once the server grants the permission, and guards a direct URL honestly', async () => {
    const server = new MockServer()
    installRuntime('gate-granted', server)
    server
      .onJson('POST', '/api/auth/login', loginResponse())
      .on('GET', '/api/sync/greenhouses', () =>
        jsonResponse({ data: [], next_cursor: null, server_time: '2026-10-24T10:00:00.000Z' }),
      )

    function Injector(): React.JSX.Element | null {
      const session = useSession()
      useEffect(() => {
        if (session.user === null) {
          void session.login(OWNER_USER.id, '1234').catch(() => undefined)
        }
        return undefined
      }, [session])
      return null
    }

    renderWithProviders(
      <>
        <Injector />
        <RoleGate permission="reports.financial" fallback={<p>gated-off</p>}>
          <p>gated-on</p>
        </RoleGate>
        <Routes>
          <Route
            path="/admin"
            element={
              <RequirePermission permission="users.manage">
                <p>admin-area</p>
              </RequirePermission>
            }
          />
        </Routes>
      </>,
      '/admin',
    )

    expect(await screen.findByText('gated-on')).toBeInTheDocument()
    expect(screen.getByText('admin-area')).toBeInTheDocument()
    expect(screen.queryByText(COPY.states.noAccess)).toBeNull()
  })

  it('tells a user without the permission that the page is closed to them', () => {
    installRuntime('route-denied', new MockServer())
    renderWithProviders(
      <Routes>
        <Route
          path="/admin"
          element={
            <RequirePermission permission="users.manage">
              <p>admin-area</p>
            </RequirePermission>
          }
        />
      </Routes>,
      '/admin',
    )
    expect(screen.getByText(COPY.states.noAccess)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: COPY.common.backHome })).toBeInTheDocument()
    expect(screen.queryByText('admin-area')).toBeNull()
  })
})

describe('sync and stat presentation', () => {
  beforeEach(() => {
    teardownRuntime()
  })

  it('announces the write state through a live region and links a failure', async () => {
    const { runtime } = installRuntime('badge', new MockServer())
    renderWithProviders(<SyncBadge />)
    expect(screen.getByText(COPY.sync.idle).closest('[aria-live="polite"]')).not.toBeNull()

    act(() => {
      runtime.sync.set({ ...runtime.sync.get(), state: 'failed', failedCount: 1, pendingCount: 2 })
    })
    const pill = screen.getByRole('button', { name: new RegExp(COPY.sync.failed) })
    expect(pill).toHaveTextContent(COPY.sync.failed)
    expect(pill).toHaveTextContent('2')
  })

  it('renders a server value inside a Latin run and never does arithmetic', () => {
    render(
      <>
        <StatCard title="الإيراد" value="1,200.00 EGP" tone="positive" />
        <StatCard title="مفقود" value={null} loading={false} />
      </>,
    )
    const money = screen.getByText('1,200.00 EGP')
    expect(money.closest('bdi')).not.toBeNull()
    expect(money.closest('bdi')).toHaveAttribute('dir', 'ltr')
    expect(screen.getByText(COPY.common.notAvailable)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'الإيراد' })).toBeInTheDocument()
  })
})
