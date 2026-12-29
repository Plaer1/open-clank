# Learn and practice

Open a saved chat and choose **Learn** beside the composer. Each chat keeps its own lesson, attempts and cards. Practice earns no course credit. You can keep chatting without starting a lesson.

## Ask about a passage

Select text in a saved message and choose **Ask about selection**. On a waiting question, choose **Ask in side chat**. Check the quoted passage, enter a question and choose **Send**. **Float** and **Dock** move the panel. **Previous side chats** reopens an earlier exchange.

The helper has no tools. Its answer and your messages are saved with the chat and can inform the next main turn. **Correct** sends a follow-up. **Close** hides the panel. Use **Stop** to interrupt a reply. If the passage changed, select it again. Side chat is unavailable in private sessions.

Return to the original question to **Answer** or dismiss it. A saved response can still be waiting for delivery. Use **Retry saved answer** to deliver the same response when the worker is available. A stale question requires a current request. Asking the helper never answers the original question.

## Start a lesson

1. In **Teach me**, enter one goal, such as “Tell correlation from causation.” Add only material you want the configured learning models to receive. They also receive your answers. Choose **Start lesson**.
2. Answer the diagnostic questions, choose **I don’t know** or **Skip diagnosis**. Review the diagnostic report. Under **Prerequisites**, choose **Learn** on an unlocked topic. **Revise plan** lets you ask for a change.
3. Explain your reasoning and rate your confidence. Open **Reveal fresh check** when ready. Passing a check unlocks dependent topics. Use **History** to revisit a step or add a correction. **Export Markdown** downloads a copy. Review it for private material before sharing.

## Practice a weak spot

Under **Practice**, enter a claim or choose **Practice prerequisite** from a lesson. Try an answer before **Get a hint**. The record distinguishes assisted attempts from independent ones. Use **Pause** to return later, **Conclude** to finish and **Retest** for a scheduled follow-up.

For a **Coding challenge**, inspect the starter and tests. Run code only in an environment you trust. Enter your code, reasoning and test observations, choose a **Manual verdict** and **Record attempt**. The dock does not execute code. A recorded pass is your report. Conclude the challenge to inspect the worked solution.

Under **Cards**, enter a cue and answer, or choose a short text file for the answer. **Preview** the text and trim it before **Add card**. The same card in multiple decks shares one schedule. Rate due cards **Again**, **Hard**, **Good** or **Easy**. **Unrated** records extra practice without rescheduling. Check the review hour and time zone before **Save schedule**. **Archive** takes a card out of review. **Restore** brings it back.

## Check what the evidence supports

Open **Learning evidence** in the Memery graph with the saved chat selected. Filter by source, inspect an observation and follow its premises or conclusions. Check conflicting claims against their sources before choosing one to practice. Recheck file access and refresh if a source changes.

The graph can include eligible chat exchanges, side help, lesson answers, corrections and selected files. Coverage tells you which material was processed. Reading a topic, asking for help and passing a check are different kinds of evidence. Missing, revoked and image-only sources can leave gaps. A graph link alone cannot establish mastery.

## Keep session notes

Expand **Session notebook** and type to create a Markdown note. Opening it alone creates nothing. Wait for **Saved** before leaving. After a failed save, **Retry** sends the draft again. If another tab changed or deleted the note, **Save a copy** preserves your version in Notes. **Reload saved note** replaces the draft with the saved version.

**Learning activities** lists extensions available on this host. Review the requested fields and attachment references before submitting. If an activity disappears or changes version, reopen it and check the saved state before trying again.

## Try a chart or inspect a figure

Open **Interactive demos**, choose **Load simulation example**, then **Run locally**. Set a speed, choose East or West and step time forward or backward to see how displacement changes.

Edit **Demo JSON · postfix formulas** to build a chart or diagram. For example, `speed t *` multiplies speed by time. Diagrams support up to four controls, 1,024 combinations of values and 24 shapes. If a draft exceeds the limit, narrow a slider’s range or remove choices.

The browser can run the loaded renderer offline. Its checks cover rendering and control values. Verify the explanation and formulas yourself. **Send goal and draft to demo model · up to 3 calls** shares the draft with the configured model and can use additional calls for repairs.

Choose an image or PDF and **Render page** to send the file to the Open Clank host. PDF rendering requires Poppler’s pdfinfo, pdftotext and pdftoppm tools. For scans without a text layer, inspect the image. Set the crop in rendered pixels from the upper left and choose **Add figure to gallery**. Select the figure and choose **Use in answer** for a drawing background. **Send selected figure to vision model** sends the figure for description and may incur provider charges.

**Remove source** clears the open gallery and invalidates its references. Copies already submitted with an answer or sent to a provider remain separate.

## Draw or dictate an answer

Draw with touch or a pointer. With **Answer drawing** focused, move with the arrow keys and press **Space** to start or finish a line. A locked background and your strokes become one image when you submit. Describe the important details in text for the tutor. A drawing stays in the chat record. Notation supports a limited set of SMILES, ABC and TikZ forms. If a preview fails, simplify the input or draw it.

Focus the answer field. Open **Dictation**, check the destination and choose **Record**. Allow microphone access over HTTPS or localhost. Stop within 60 seconds, review the transcript and choose **Insert transcript**. **Esc** cancels. Switching fields can discard a pending result.

- **Parakeet** transcribes on the Open Clank host. A remote browser still sends audio to that host. The host needs optional onnx-asr CPU support. **Download Parakeet** fetches about 671 MB from Hugging Face for your account. **Remove Parakeet** deletes that model copy.
- A managed destination sends audio through the configured speech route. Check the displayed provider before recording. Its retention and billing rules apply.

## Choose models and recover work

In **Settings → AI Defaults → Learning roles**, choose a role. A shared model slot can affect several roles. Use the role override to change one. Review shared instructions and enabled sections with **Refresh preview**, then **Save learning settings**. If the account or settings changed, save a separate copy of your edits before reloading.

Explicit cache durations require Anthropic or a compatible OpenRouter model. Session choices take precedence. Unsupported model, reasoning or cache choices can stop a request. Return to provider defaults or choose an available model. Cache settings cannot guarantee a hit. Deep Research uses the researcher role and skips repeated search queries. Check the linked sources for each claim. A search result can miss relevant documents.

After a long reply, Open Clank may summarize earlier messages while you read. Check dates, figures and exact wording against the original exchange. The context meter estimates what fits in the next request. Missing usage or price data leaves cost uncertain.

CLI tutoring requires a configured host and separate account opt-in. Select **Claude Code** or **Antigravity** only if you want that CLI account to receive the question and up to four previous exchanges. Use provider defaults for model settings. Tools are disabled. The selected account’s billing and retention rules apply.

## Resume after an interruption

Save drafts before reloading after an upgrade. Cached controls can open while the server is unreachable. Loading saved lessons, saving notes and running models still require their services. Optional speech models download separately from the browser cache.

Check **Activity** for active work. **Stop** asks to cancel it. After a disconnect, reopen the same saved chat and choose **Refresh** before resubmitting. A restart can interrupt unfinished work while a waiting question remains. Confirm the last saved answer first. A new model request can incur another charge.
