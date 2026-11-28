import type { AgentMessage } from "../../../../../../shared/agent";
import { isLiveRun, type RunIntent } from "../../../../../../shared/run";
import { emptyChatDraft } from "../../../../app/useChatDrafts";
import { chatKey } from "../../../../app/useWorkspaceChats";
import { chatId, type ChatDestination } from "../../layout/tabs";
import { useChatContext } from "./ChatContext";
import ActivityPanel from "./activity/ActivityPanel";
import Composer from "./composer/Composer";
import RunControls from "./run/RunControls";
import Transcript from "./transcript/Transcript";
import {
  imagesFromAttachments,
  messageWithAttachments,
  type ChatAttachment,
} from "./attachments";
import { useAttachmentPicker } from "./composer/useAttachmentPicker";

export interface ComposerDraft {
  text: string;
  attachments: ChatAttachment[];
}

interface ChatViewProps {
  conversation: ChatDestination;
  tabId: string;
}

const noMessages: AgentMessage[] = [];

export default function ChatView({ conversation, tabId }: ChatViewProps) {
  const { agents, chatDrafts, chatSession, showSavedChat, positions } =
    useChatContext();
  const conversationId = conversation.id;
  const draftId = chatId(conversation);
  const identity = { agentId: conversation.agentId, id: draftId };
  const key = chatKey(identity);
  const draft = chatDrafts.drafts.get(draftId) ?? emptyChatDraft;
  const chat = chatSession.chats.get(key);
  const agent = agents?.ok
    ? agents.value.find((item) => item.id === conversation.agentId)
    : undefined;
  const onDraftChange = (change: Partial<ComposerDraft>) =>
    chatDrafts.patch(conversation, change);
  const onError = (error: string) => chatSession.setError(key, error);
  const onReload = () => {
    if (conversation.id !== undefined) chatSession.load(conversation, true);
  };
  const result = chat?.result;
  const messages =
    chat?.messages ?? (result?.ok ? result.value.messages : noMessages);
  const run = chat?.run;
  const busy = Boolean(run && isLiveRun(run));
  const submitting = Boolean(chat?.submitting);
  const loaded = !conversationId || result?.ok === true;
  const changeAttachments = (attachments: ChatAttachment[]) =>
    onDraftChange({ attachments });
  const attachmentPicker = useAttachmentPicker(
    draftId,
    draft.attachments,
    changeAttachments,
  );
  const transcript = result?.ok
    ? { ok: true as const, value: { ...result.value, messages } }
    : result;

  async function send(intent: RunIntent) {
    if (!agent || !loaded || submitting) return;
    if (intent !== "message") {
      await chatSession.submit(identity, { text: "", intent });
      return;
    }
    if (!draft.text.trim() && !draft.attachments.length) return;

    let text: string;
    try {
      text = messageWithAttachments(draft.text, draft.attachments);
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "Could not prepare attachments.",
      );
      return;
    }

    await chatSession.submit(identity, { text, intent }, {
      images: imagesFromAttachments(draft.attachments),
      messageId: chatDrafts.get(draftId)?.pendingId,
      location: conversation.location,
      started: (pendingId) => {
        chatDrafts.patch(conversation, { pendingId });
        chatDrafts.checkpoint();
      },
      accepted: (saved, pendingId) => {
        if (chatDrafts.get(draftId)?.pendingId === pendingId) {
          chatDrafts.clear(draftId);
        }
        showSavedChat(saved);
      },
    });
  }

  async function stop() {
    if (!run || !isLiveRun(run)) return;
    try {
      await window.granite.stop(run.id);
    } catch {
      onError("Could not stop the reply.");
    }
  }

  return (
    <div className="workspace-chat" data-chat-draft-id={draftId}>
      <div className="workspace-chat-layout">
        <Transcript
          draft={!conversationId}
          result={transcript}
          path={conversation.path}
          retry={onReload}
          readPosition={() => positions.current.get(tabId)}
          savePosition={(position) => positions.current.set(tabId, position)}
        />

        <ActivityPanel
          agentId={agent?.id}
          conversationId={conversationId}
          loaded={loaded}
          messages={messages}
        />

        {/* The user input area as a whole */}
        <div className="composer-area">
          {!busy && (
            <RunControls
              run={run}
              messages={messages}
              disabled={!loaded || submitting}
              onContinue={() => send("continue")}
              onRunPending={() => send("pending")}
            />
          )}

          {chat?.error && (
            <div className="error" role="alert">
              {chat.error}

              <button
                type="button"
                className="dismiss"
                aria-label="Dismiss error"
                onClick={() => onError("")}
              >
                ×
              </button>
            </div>
          )}

          <Composer
            agent={agent}
            draft={draft.text}
            attachments={draft.attachments}
            attachmentPicker={attachmentPicker}
            onAttachmentsChange={changeAttachments}
            loaded={loaded}
            submitting={submitting}
            run={run}
            onDraftChange={(text) => onDraftChange({ text })}
            onSend={() => send("message")}
            onStop={stop}
          />
        </div>
      </div>
    </div>
  );
}
