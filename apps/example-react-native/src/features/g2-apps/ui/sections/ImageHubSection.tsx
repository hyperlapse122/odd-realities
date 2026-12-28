import { NativeText as Text, NativeField as TextInput } from '../../../../screens/ui';
import { useState } from 'react';
import { Image, View } from 'react-native';

import { PanelCard } from '../../../../screens/ui';

import { G2_APPS_SECTIONS } from '../../types';
import { ActionGroup, InfoRow, OpLine, SectionAction, SectionActionVariant, type AppsSectionProps } from '../section-support';

const SECTION = G2_APPS_SECTIONS[9];

function rawFixturePixels(): Uint8Array {
  const width = 8;
  const height = 8;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = (x + y) % 2 === 0 ? 230 : 32;
      const offset = (y * width + x) * 4;
      rgba[offset] = value;
      rgba[offset + 1] = value;
      rgba[offset + 2] = value;
      rgba[offset + 3] = 255;
    }
  }
  return rgba;
}

export function ImageHubSection({ state, g2Ready, presenter }: AppsSectionProps) {
  const hub = state.evenHub;
  const [imuFreq, setImuFreq] = useState('200');
  const [menuTitle, setMenuTitle] = useState('Even Menu');
  const [notice, setNotice] = useState<string | null>(null);
  const frequency = Number(imuFreq) >= 100 && Number(imuFreq) <= 1000 ? Number(imuFreq) : 200;
  return (
    <PanelCard testID={`apps-section-${SECTION.id}`}>
      <Text accessibilityRole="header">Image preview</Text>
      <InfoRow label="Page" value={hub.pageOpen ? 'Open' : 'Closed'} />
      <InfoRow label="Image status" value={hub.imageStatus} />
      <InfoRow
        label="Tiles/frames/bytes"
        value={`${hub.imageTiles} / ${hub.imageFragments} / ${hub.imageBytes}B`}
      />
      <InfoRow
        label="Last ACK"
        value={`field=${hub.lastAckField ?? '-'} code=${hub.lastAckCode ?? '-'}`}
      />
      <InfoRow label="IMU" value={hub.imuEnabled ? 'On' : 'Off'} />
      <InfoRow label="IMU latest" value={hub.lastImu ?? '-'} />
      <InfoRow label="IMU timestamp" value={hub.lastImuAt ?? '-'} />
      <InfoRow label="Native menu" value={hub.menuOpen ? hub.menuTitle ?? 'Open' : 'Closed'} />
      <InfoRow label="Menu items" value={hub.menuItems.join(', ') || '-'} />
      {hub.lastEvent !== null ? <InfoRow label="Last event" value={hub.lastEvent} /> : null}
      {hub.error !== null ? <InfoRow label="Error" value={hub.error} /> : null}
      <OpLine testID="apps-evenhub-op" op={hub.op} fallback="Idle" />
      {hub.imagePreviewPngDataUri !== null ? (
        <View>
          <Text testID="apps-evenhub-preview-size">
            {`PNG preview ${hub.imagePreviewWidth}x${hub.imagePreviewHeight}`}
          </Text>
          <Image
            testID="apps-evenhub-preview"
            accessibilityLabel="EvenHub image preview"
            source={{ uri: hub.imagePreviewPngDataUri }}
            resizeMode="contain"
            style={{
              width: '100%',
              maxWidth: hub.imagePreviewWidth,
              aspectRatio: hub.imagePreviewWidth / hub.imagePreviewHeight,
            }}
          />
        </View>
      ) : null}
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-even-hub-show-sample-image"
          text="Show sample image"
          tone="primary"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2EvenHubShowSampleImage();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-even-hub-show-bitmap"
          text="Choose image (gallery)"
          disabled={!g2Ready}
          onPress={() => {
            setNotice(null);
            presenter.pickEvenHubImage().then(
              (payload) => {
                if (payload !== null) void presenter.actions.g2EvenHubShowBitmap(payload, 'Selected image');
              },
              (error: unknown) => {
                setNotice(`Could not open the picked image: ${error instanceof Error ? error.message : String(error)}`);
              },
            );
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-even-hub-show-bitmap"
          suffix="raw-fixture"
          text="Show test pattern"
          disabled={!g2Ready}
          onPress={() => {
            setNotice(null);
            void presenter.actions.g2EvenHubShowBitmap(
              { kind: 'rgba', width: 8, height: 8, rgba: rawFixturePixels() },
              'Raw fixture',
            );
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-even-hub-rebuild-image"
          text="Refresh image"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2EvenHubRebuildImage();
          }}
        />
        <SectionAction
          actionId="action.console.g2-even-hub-close"
          text="Close EvenHub page"
          tone="danger"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2EvenHubClose();
          }}
        />
      </ActionGroup>
      <Text accessibilityRole="header">Motion and menu controls</Text>
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-even-hub-set-imu"
          text="Enable IMU"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2EvenHubSetImu(true, frequency);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-even-hub-set-imu"
          suffix="disable"
          text="Disable IMU"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2EvenHubSetImu(false, frequency);
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-even-hub-show-menu"
          text="Generate menu page"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2EvenHubShowMenu(menuTitle, ['Translate', 'Note', 'Quicklist', 'Even AI']);
          }}
        />
        <SectionAction
          actionId="action.console.g2-even-hub-show"
          text="EvenHub text page"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2EvenHubShow(
              'Odd Realities',
              'EvenHub check\nNative images, menus, and IMU are available.',
            );
          }}
        />
      </ActionGroup>
      <TextInput
        testID="apps-evenhub-imu-frequency"
        accessibilityLabel="IMU report interval"
        value={imuFreq}
        onChangeText={setImuFreq}
      />
      <TextInput
        testID="apps-evenhub-menu-title"
        accessibilityLabel="Menu title"
        value={menuTitle}
        onChangeText={setMenuTitle}
      />
      {notice !== null ? (
        <Text testID="apps-evenhub-notice">
          {notice}
        </Text>
      ) : null}
    </PanelCard>
  );
}
