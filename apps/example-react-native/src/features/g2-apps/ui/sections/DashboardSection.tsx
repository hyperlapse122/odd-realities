import { NativeText as Text, NativeField as TextInput } from '../../../../screens/ui';
import { useState } from 'react';

import { DashboardExtLayout } from '@hyperlapse122/odd-realities-protocol';

import { OptionField } from '../../../../screens/OptionField';
import { dashboardOptions, languageOptions, settingLabel } from '../../../tools/setting-options';
import { PanelCard } from '../../../../screens/ui';
import { parseIntegerInput } from '../../local-engine';
import { G2_APPS_SECTIONS } from '../../types';
import { ActionGroup, InfoRow, OpLine, SectionAction, SectionActionVariant, type AppsSectionProps } from '../section-support';

const SECTION = G2_APPS_SECTIONS[8];
const WIDGET_SEQUENCES = [
  DashboardExtLayout.WIDGET_NEWS,
  DashboardExtLayout.WIDGET_STOCK,
  DashboardExtLayout.WIDGET_SCHEDULE,
  DashboardExtLayout.WIDGET_HEALTH,
  DashboardExtLayout.WIDGET_QUICKLIST,
  DashboardExtLayout.WIDGET_NOTE,
  DashboardExtLayout.WIDGET_USER_EXT,
] as const;

export function DashboardSection({ state, g2Ready, presenter }: AppsSectionProps) {
  const dash = state.dashboard;
  const menu = state.menu;
  const sync = state.syncInfo;
  const [language, setLanguage] = useState(0);
  const [timeout, setTimeoutValue] = useState(5);
  const onboarding = state.onboarding;
  const [moveSeq, setMoveSeq] = useState<number>(dash.extWidgets[0] ?? 0);
  const [ueName, setUeName] = useState(dash.extUserExtName);
  const [ueMini, setUeMini] = useState(dash.extMini);
  const [ueX, setUeX] = useState(String(dash.extLayoutX));
  const [ueY, setUeY] = useState(String(dash.extLayoutY));
  const [ueH, setUeH] = useState(String(dash.extLayoutHeight));
  const [ueL, setUeL] = useState(String(dash.extLayoutLength));
  const effectiveMoveSeq = dash.extWidgets.includes(moveSeq) ? moveSeq : dash.extWidgets[0] ?? 0;
  const applyUserExt = () => {
    presenter.actions.g2DashboardExtSetUserExt({
      name: ueName,
      mini: ueMini,
      layoutX: parseIntegerInput(ueX, 0),
      layoutY: parseIntegerInput(ueY, 0),
      layoutHeight: parseIntegerInput(ueH, 32, 0, 144),
      layoutLength: parseIntegerInput(ueL, 144, 0, 576),
    });
  };
  return (
    <PanelCard testID={`apps-section-${SECTION.id}`}>
      <Text accessibilityRole="header">Dashboard and menu</Text>
      <InfoRow label="Dashboard" value={dash.status} />
      <InfoRow label="Glass state" value={dash.deviceState ?? '-'} />
      <InfoRow label="Last sync" value={dash.lastSync ?? '-'} />
      <InfoRow label="Menu" value={menu.status} />
      <InfoRow label="Menu response" value={menu.lastResp?.toString() ?? '-'} />
      <InfoRow
        label="SyncInfo bg/fg"
        value={`${sync.backgroundAppId ?? '-'} / ${sync.foregroundAppId ?? '-'}`}
      />
      {dash.error !== null ? <InfoRow label="Error" value={dash.error} /> : null}
      <OpLine testID="apps-dashboard-op" op={dash.op} fallback="Idle" />
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-push-dashboard-demo"
          text="Send weather & schedule"
          tone="primary"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2PushDashboardDemo();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-push-health-snapshot"
          text="Send health snapshot"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2PushHealthSnapshot();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-push-menu-info"
          text="Resend menu info"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2PushMenuInfo();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-request-sync-info"
          text="Request SyncInfo"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2RequestSyncInfo();
          }}
        />
      </ActionGroup>
      <OptionField testID="dashboard-language" label="Glasses language" enabled={g2Ready}
        value={language} options={languageOptions} onChange={setLanguage} />
      <SectionAction
        actionId="action.glassapps.g2-set-language-index"
        text={`Send language: ${settingLabel(languageOptions, language)}`}
        disabled={!g2Ready}
        onPress={() => presenter.actions.g2SetLanguageIndex(language)}
      />
      <OptionField testID="dashboard-timeout" label="Turn off dashboard after" enabled={g2Ready}
        value={timeout} options={dashboardOptions} onChange={setTimeoutValue} />
      <SectionAction
        actionId="action.glassapps.g2-set-dashboard-auto-close"
        text={`Send timeout: ${settingLabel(dashboardOptions, timeout)}`}
        disabled={!g2Ready}
        onPress={() => presenter.actions.g2SetDashboardAutoClose(timeout)}
      />
      <OpLine testID="dashboard-setting-result" op={sync.op} fallback="Choose a setting to send" />
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-send-onboarding"
          text="Begin setup"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2SendOnboarding(1);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-send-onboarding"
          suffix="touch"
          text="Practice opening the menu"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2SendOnboarding(2, 5);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-send-onboarding"
          suffix="head-up"
          text="Practice raising your head"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2SendOnboarding(3);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-send-onboarding"
          suffix="finish"
          text="Finish setup"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2SendOnboarding(4);
          }}
        />
      </ActionGroup>
      <InfoRow label="Onboarding" value={onboarding.status} />
      {dash.widgets.map((widget) => (
        <InfoRow key={`${widget.kind}:${widget.title}`} label={widget.title} value={widget.lines.join(' · ')} />
      ))}
      {menu.items.slice(0, 5).map((item) => (
        <InfoRow
          key={`${item.appId}:${item.name}`}
          label={`Menu #${item.appId} ${item.name}`}
          value={`type=${item.itemType} icon=${item.iconNum}`}
        />
      ))}
      <Text accessibilityRole="header">Widget layout</Text>
      <InfoRow label="Upload" value={dash.extUploadStatus ?? 'Idle'} />
      <InfoRow label="File info" value={dash.extInfoStatus ?? '-'} />
      <InfoRow
        label="Glass file exists"
        value={dash.extFileExists === null ? '-' : dash.extFileExists ? 'Present' : 'Absent'}
      />
      <InfoRow label="Version / hash" value={`${dash.extVersion ?? '-'} / ${dash.extHash?.slice(0, 24) ?? '-'}`} />
      <InfoRow
        label="Last file"
        value={
          dash.extLastFileSize > 0
            ? `${dash.extLastFileSize}B · ${dash.extFragments} fragments (4094B)`
            : '-'
        }
      />
      <InfoRow
        label="Upload session/progress"
        value={`${dash.extSessionId ?? '-'} · ${dash.extUploadProgress}%`}
      />
      <OpLine testID="apps-dashboard-op-detail" op={dash.op} fallback="Idle" />
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-dashboard-ext-set-pos"
          text="Watchface LEFT"
          onPress={() => presenter.actions.g2DashboardExtSetPos(DashboardExtLayout.POS_LEFT)}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-dashboard-ext-set-pos"
          suffix="center"
          text="CENTER"
          onPress={() => presenter.actions.g2DashboardExtSetPos(DashboardExtLayout.POS_CENTER)}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-dashboard-ext-set-pos"
          suffix="right"
          text="RIGHT"
          onPress={() => presenter.actions.g2DashboardExtSetPos(DashboardExtLayout.POS_RIGHT)}
        />
      </ActionGroup>
      <ActionGroup>
        {WIDGET_SEQUENCES.map((seq, index) => {
          const label = `${dash.extWidgets.includes(seq) ? '✔' : '＋'} ${DashboardExtLayout.widgetName(seq)}`;
          return index === 0 ? (
            <SectionAction
              key={seq}
              actionId="action.glassapps.g2-dashboard-ext-toggle-widget"
              text={label}
              onPress={() => presenter.actions.g2DashboardExtToggleWidget(seq)}
            />
          ) : (
            <SectionActionVariant
              key={seq}
              actionId="action.glassapps.g2-dashboard-ext-toggle-widget"
              suffix={`widget-${seq}`}
              text={label}
              onPress={() => presenter.actions.g2DashboardExtToggleWidget(seq)}
            />
          );
        })}
      </ActionGroup>
      <InfoRow
        label="Current order"
        value={dash.extWidgets.map((seq) => DashboardExtLayout.widgetName(seq)).join(' → ') || '-'}
      />
      <ActionGroup>
        {dash.extWidgets.map((seq, index) =>
          index === 0 ? (
            <SectionAction
              key={seq}
              actionId="action.glassapps.g2-dashboard-ext-move-widget"
              text={`Move ${DashboardExtLayout.widgetName(effectiveMoveSeq)} forward`}
              onPress={() => presenter.actions.g2DashboardExtMoveWidget(effectiveMoveSeq, true)}
            />
          ) : (
            <SectionActionVariant
              key={seq}
              actionId="action.glassapps.g2-dashboard-ext-move-widget"
              suffix={`select-${seq}`}
              text={DashboardExtLayout.widgetName(seq)}
              onPress={() => setMoveSeq(seq)}
            />
          ),
        )}
        <SectionActionVariant
          actionId="action.glassapps.g2-dashboard-ext-move-widget"
          suffix="backward"
          text={`Move ${DashboardExtLayout.widgetName(effectiveMoveSeq)} backward`}
          onPress={() => presenter.actions.g2DashboardExtMoveWidget(effectiveMoveSeq, false)}
        />
      </ActionGroup>
      <Text accessibilityRole="header">Widget contents</Text>
      <Text>Widget name</Text>
      <TextInput
        testID="apps-dashboard-user-ext-name"
        accessibilityLabel="Widget name"
        value={ueName}
        onChangeText={setUeName}
      />
      <Text>Horizontal offset</Text>
      <TextInput
        testID="apps-dashboard-user-ext-x"
        accessibilityLabel="Horizontal offset"
        value={ueX}
        onChangeText={setUeX}
      />
      <Text>Vertical offset</Text>
      <TextInput
        testID="apps-dashboard-user-ext-y"
        accessibilityLabel="Vertical offset"
        value={ueY}
        onChangeText={setUeY}
      />
      <Text>Height</Text>
      <TextInput
        testID="apps-dashboard-user-ext-height"
        accessibilityLabel="Height"
        value={ueH}
        onChangeText={setUeH}
      />
      <Text>Length</Text>
      <TextInput
        testID="apps-dashboard-user-ext-length"
        accessibilityLabel="Length"
        value={ueL}
        onChangeText={setUeL}
      />
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-dashboard-ext-set-user-ext"
          text="Apply widget changes"
          onPress={applyUserExt}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-dashboard-ext-set-user-ext"
          suffix="toggle-mini"
          text={ueMini ? 'Expand widget' : 'Shrink widget'}
          onPress={() => {
            setUeMini(!ueMini);
          }}
        />
      </ActionGroup>
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-request-dashboard-ext-info"
          text="Check saved layout"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2RequestDashboardExtInfo();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-preview-dashboard-ext-layout"
          text="Preview layout / generate file"
          onPress={() => presenter.actions.g2PreviewDashboardExtLayout()}
        />
        <SectionAction
          actionId="action.glassapps.g2-upload-dashboard-ext-layout"
          text="Upload widget layout"
          tone="primary"
          disabled={!g2Ready}
          onPress={() => {
            applyUserExt();
            presenter.actions.g2UploadDashboardExtLayout();
          }}
        />
      </ActionGroup>
    </PanelCard>
  );
}
