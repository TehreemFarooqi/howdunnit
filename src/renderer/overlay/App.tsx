import React, { useEffect, useRef, useState } from 'react';
import { prettyAccelerator } from '../common/accelerator';
import { rendererPlatform } from '../common/host-platform';
import { fontSizePatch, opacityPatch } from '../common/meeting-bar';
import { microphoneChoices, microphoneListState, outputName } from '../common/devices';
import { useAsk } from '../common/useAsk';
import {
  BAR_CARD_GAP,
  BAR_DEFAULTS,
  barView,
  cardMaxHeight,
  cardQuestion,
  mayReportHeight,
  meetingProjectId,
} from './bar-view';
import { formatElapsed } from './elapsed';
import { AnswerCard } from './components/AnswerCard';
import { Bar, BarNotes, PauseAnnouncer } from './components/Bar';
import { BarMenu } from './components/BarMenu';
import { DeviceMenu } from './components/DeviceMenu';
import { Tile } from './components/Tile';
import {
  chooseMicrophone,
  goOnListening,
  hushBarSettingErrors,
  openMainWindow,
  pressSource,
  setBarSetting,
  stopMeeting,
} from './controller';
import { useAnswerKeys } from './hooks/useAnswerKeys';
import { useAskField } from './hooks/useAskField';
import { useContentHeight, useMenuRoom, windowCap } from './hooks/useBarLayout';
import { useCollapse } from './hooks/useCollapse';
import { useDeviceList } from './hooks/useDeviceList';
import { useNow } from './hooks/useNow';
import { usePanels } from './hooks/usePanels';
import { useOverlayStore } from './store';

export function App(): React.JSX.Element {
  const settings = useOverlayStore((s) => s.settings);
  const meeting = useOverlayStore((s) => s.meeting);
  const ownMeetingSeen = useOverlayStore((s) => s.ownMeetingSeen);
  const notices = useOverlayStore((s) => s.notices);
  const failed = useOverlayStore((s) => s.failed);
  const micDeviceId = useOverlayStore((s) => s.micDeviceId);
  const busy = useOverlayStore((s) => s.busy);
  const noticeSeq = useOverlayStore((s) => s.noticeSeq);
  const turns = useOverlayStore((s) => s.turns);
  const level = useOverlayStore((s) => s.level);
  const autoPaused = useOverlayStore((s) => s.autoPaused);
  const listeningSince = useOverlayStore((s) => s.listeningSince);
  const heardQuestions = useOverlayStore((s) => s.heardQuestions);
  const saveError = useOverlayStore((s) => s.saveError);

  const ask = useAsk();
  const [expanded, setExpanded] = useState(false);
  const micMenuButton = useRef<HTMLButtonElement>(null);
  const pcMenuButton = useRef<HTMLButtonElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);

  const s = settings ?? BAR_DEFAULTS;
  const listening = meeting.state === 'listening';
  // The project the meeting answers about, not the active project: main answers every question of the bar from the meeting's own.
  const projectId = meetingProjectId(meeting);
  const answering = ask.blocked;
  const view = barView({
    meeting,
    ownMeetingSeen,
    notices,
    failed,
    turns,
    settings,
    level,
    autoPaused,
    expanded,
    answering,
    busy,
  });
  const now = useNow(listening);
  const elapsed = formatElapsed(listeningSince === null ? 0 : now - listeningSince);
  const answerFailed = ask.state.status === 'error';
  const lines = view.pausedLine ? [view.pausedLine, ...view.notices] : view.notices;
  const notice = lines.length > 0 ? lines.join(' ') : null;
  const { shape, setCollapsed } = useCollapse({ answering, answerFailed, autoPaused, notice, noticeSeq });
  const collapsed = shape.collapsed;
  const aboveCard = useContentHeight(rootRef, topRef, !mayReportHeight(shape));
  const { panel, toggle, close } = usePanels(view, collapsed);
  useMenuRoom(rootRef, topRef, panel !== null);
  const menuOpen = panel === 'meeting';
  useEffect(() => {
    if (panel !== 'meeting') hushBarSettingErrors();
  }, [panel]);
  const devices = useDeviceList(panel);
  const { typing, question, setQuestion, field, inputRef, submit } = useAskField({
    listening,
    projectId,
    answering,
    collapsed,
    ask: ask.ask,
  });
  const { askHeard, askAuto } = ask;
  useAnswerKeys({ listening, projectId, askHeard, askAuto });

  const platform = rendererPlatform();
  const accelerator = prettyAccelerator(s.hotkeys.askNow, platform);
  const collapseKey = prettyAccelerator(s.hotkeys.toggleVisibility, platform);
  const style = {
    '--bar-alpha': view.alpha.bar,
    '--card-alpha': view.alpha.card,
    '--answer-font-size': `${s.overlay.fontSize + 0.5}px`,
  } as React.CSSProperties;

  if (collapsed) {
    return (
      <div className="bar-root" ref={rootRef} style={style}>
        <PauseAnnouncer line={view.pausedLine} />
        <Tile
          level={view.level}
          capturing={view.capturing}
          paused={view.pausedLine !== null}
          onExpand={() => setCollapsed(false)}
        />
      </div>
    );
  }

  return (
    <div className="bar-root" ref={rootRef} style={style}>
      <PauseAnnouncer line={view.pausedLine} />
      <div className="bar-top" ref={topRef}>
        <Bar
          view={view}
          elapsed={elapsed}
          accelerator={accelerator}
          expanded={expanded}
          menuOpen={menuOpen}
          typing={typing}
          question={question}
          answering={answering}
          onToggleExpanded={() => setExpanded((e) => !e)}
          onMenu={() => toggle('meeting')}
          onCollapse={() => setCollapsed(true)}
          collapseKey={collapseKey}
          onAnswer={() => askHeard(projectId)}
          onAskToggle={() => (typing ? field.close() : field.open())}
          onQuestion={setQuestion}
          onSubmit={submit}
          onCloseInput={() => field.close()}
          onEnd={() => void stopMeeting()}
          onGoOn={() => void goOnListening()}
          devicePanel={panel === 'mic' ? 'mic' : panel === 'pc' ? 'pc' : null}
          onSource={(name) => void pressSource(name)}
          onDevicePanel={(name) => toggle(name)}
          deviceButtonRefs={{ mic: micMenuButton, pc: pcMenuButton }}
          inputRef={inputRef}
          menuButtonRef={menuButton}
        />
        <BarNotes view={view} />
        {(panel === 'mic' || panel === 'pc') && (
          <DeviceMenu
            kind={panel}
            choices={microphoneChoices(devices.devices)}
            listState={microphoneListState({
              loaded: devices.loaded,
              failed: devices.failed,
              devices: devices.devices,
              holdsMicrophone: micDeviceId !== null,
            })}
            busy={busy[panel]}
            currentId={micDeviceId}
            outputName={outputName(devices.devices)}
            anchorRef={panel === 'mic' ? micMenuButton : pcMenuButton}
            onChoose={(id) => {
              close();
              void chooseMicrophone(id);
            }}
            onClose={() => close()}
          />
        )}
        {menuOpen && (
          <BarMenu
            autoOn={view.autoOn}
            opacity={s.overlay.opacity}
            fontSize={s.overlay.fontSize}
            saveError={saveError}
            anchorRef={menuButton}
            onAuto={(next) => void setBarSetting({ meeting: { autoAnswer: next } })}
            onOpacity={(v) => void setBarSetting(opacityPatch(v))}
            onFontSize={(v) => void setBarSetting(fontSizePatch(v))}
            onOpenMain={() => {
              close('meeting');
              openMainWindow();
            }}
            onEnd={() => void stopMeeting()}
            onClose={() => close('meeting')}
          />
        )}
      </div>
      <AnswerCard
        state={ask.state}
        question={cardQuestion(ask.asked, heardQuestions, ask.requestId)}
        maxHeight={cardMaxHeight(windowCap(), aboveCard, BAR_CARD_GAP)}
        onClose={ask.dismiss}
      />
    </div>
  );
}
