import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { createAskField, submitAction, type AskField } from '../ask-field';
import { askFieldApi } from '../controller';

/** The typed question: its field, its text, and the window's focus (asked for only when a field opens, given back whenever it goes; see ask-field.ts). */
export function useAskField(o: {
  listening: boolean;
  projectId: string | null;
  answering: boolean;
  collapsed: boolean;
  ask(projectId: string, question: string): void;
}): {
  typing: boolean;
  question: string;
  setQuestion(value: string): void;
  field: AskField;
  inputRef: React.RefObject<HTMLInputElement | null>;
  submit(): void;
} {
  const [typing, setTyping] = useState(false);
  const [question, setQuestion] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const live = useRef({ listening: o.listening });
  live.current = { listening: o.listening };

  const fieldRef = useRef<AskField | null>(null);
  if (fieldRef.current === null) {
    fieldRef.current = createAskField(
      askFieldApi,
      setTyping,
      () => live.current.listening,
    );
  }
  const field = fieldRef.current;
  // The field takes the cursor once it is drawn: an effect runs after that, a timer can run before it.
  useEffect(() => {
    if (typing) inputRef.current?.focus();
  }, [typing]);
  // The meeting left listening, or the page is going: the field goes with it, and the focus is given back.
  useEffect(() => {
    if (!o.listening) field.close();
  }, [o.listening, field]);
  useEffect(() => () => field.close(), [field]);
  // Collapsing takes the typed field away with the bar that held it (the field gives the window's focus back).
  useEffect(() => {
    if (o.collapsed) field.close();
  }, [o.collapsed, field]);

  const submit = (): void => {
    // Enter while an answer is being written keeps the field and its text for when it is done.
    const action = submitAction({ question, projectId: o.projectId, answering: o.answering });
    if (action === 'keep') return;
    if (action === 'send' && o.projectId) o.ask(o.projectId, question.trim());
    setQuestion('');
    field.close();
  };

  return { typing, question, setQuestion, field, inputRef, submit };
}
