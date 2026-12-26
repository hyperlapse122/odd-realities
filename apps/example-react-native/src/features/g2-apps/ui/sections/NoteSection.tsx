import { NativeText as Text, NativeField as TextInput } from '../../../../screens/ui';
import { useState } from 'react';

import { PanelCard } from '../../../../screens/ui';
import { G2_APPS_SECTIONS } from '../../types';
import { ActionGroup, InfoRow, OpLine, SectionAction, SectionActionVariant, type AppsSectionProps } from '../section-support';

const SECTION = G2_APPS_SECTIONS[1];

export function NoteSection({ state, g2Ready, presenter }: AppsSectionProps) {
  const n = state.note;
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedOnPhone, setSavedOnPhone] = useState(false);
  const firstNote = state.local.notes[0];
  const firstNoteId = firstNote?.id ?? 1;
  const selectedId = n.selectedNoteId ?? firstNoteId;
  return (
    <PanelCard testID={`apps-section-${SECTION.id}`}>
      <Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: '600' }}>New note</Text>
      <TextInput
        testID="apps-note-draft-input"
        accessibilityLabel="Note draft content"
        multiline
        placeholder="What do you want to remember?"
        value={draft}
        onChangeText={(value) => {
          setSavedOnPhone(false);
          setDraft(value);
        }}
      />
      <SectionAction
        actionId="action.glassapps.g2-note-simulate-draft-save"
        text="Save on phone"
        disabled={saving || draft.trim().length === 0}
        tone="primary"
        onPress={() => {
          setSaving(true);
          void presenter.actions.g2NoteSimulateDraftSave(draft).then((saved) => {
            setSavedOnPhone(saved);
            if (saved) setDraft((current) => current === draft ? '' : current);
          }).finally(() => setSaving(false));
        }}
      />
      {savedOnPhone && <Text testID="apps-note-local-saved">Saved on phone</Text>}
      <Text accessibilityRole="header">Lens preview</Text>
      <InfoRow label="Status" value={n.status} />
      <InfoRow label="Selected note" value={n.selectedTitle ?? n.selectedNoteId ?? '-'} />
      <InfoRow
        label="Page"
        value={n.totalPages > 0 ? `${n.currentPage + 1}/${n.totalPages}` : '-'}
      />
      {n.error !== null ? <InfoRow label="Error" value={n.error} /> : null}
      <OpLine testID="apps-note-op" op={n.op} fallback="Idle" />
      <Text>Glasses requests</Text>
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-note-simulate-list-request"
          text="Request note list"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2NoteSimulateListRequest(0);
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-note-simulate-detail-request"
          text="Request first note"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2NoteSimulateDetailRequest(firstNoteId);
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-note-simulate-page-request"
          text="Request first page"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2NoteSimulatePageRequest(firstNoteId, 0);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-note-simulate-page-request"
          suffix="page-1"
          text="Request second page"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2NoteSimulatePageRequest(firstNoteId, 1);
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-note-close"
          text="Close note"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2NoteClose();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-note-refresh"
          text="Refresh note"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2NoteRefresh();
          }}
        />
      </ActionGroup>
      <Text>
        Note list ({state.local.notes.length} items) · selected {String(selectedId)} · locale {state.local.locale}
      </Text>
      {state.local.notes.slice(0, 5).map((note) => (
        <InfoRow
          key={String(note.id)}
          label={`#${String(note.id)} ${note.title}`}
          value={note.body.replace(/\n/g, ' ').slice(0, 36)}
        />
      ))}
      {n.currentText.length > 0 ? (
        <Text testID="apps-note-current-text">
          {`Current page\n${n.currentText}`}
        </Text>
      ) : null}
      {n.draft.length > 0 ? (
        <Text testID="apps-note-draft-text">
          {`Draft\n${n.draft}`}
        </Text>
      ) : null}
      <Text>
        Note pages use 8 lines per page; draft save persists only notes in the injected local store and
        never treats transport writes as a device ACK.
      </Text>
    </PanelCard>
  );
}
