"""Starter copy for editable journal pages. Wiki destinations are stable across languages."""

from __future__ import annotations

# File title, heading, two paragraphs, five manual labels and two external labels.
_COPY = {
    "en": (
        "Welcome to your journal", "Your journal",
        "Keep pages, pictures and sources here. Link related pages so you can find your way back.",
        "Choose **New journal page** in Editor’s file sidebar (Explorer). Link a page by typing its name in double brackets. Its backlinks show which other pages refer to it.",
        "Using your journal", "Writing and saving", "Formatting examples", "See your links on a map", "Run Open Clank in Minimal",
        "Obsidian’s guide to links", "Andrej Karpathy’s LLM Wiki",
    ),
    "ar": (
        "مرحبًا بك في دفتر يومياتك", "دفتر يومياتك",
        "اجمع صفحاتك وصورك ومصادرك هنا، واربط الصفحات التي تتناول موضوعًا واحدًا لتعود إليها بسهولة.",
        "اختر **صفحة جديدة في دفتر اليوميات** من شريط الملفات الجانبي في المحرر (المستكشف). اكتب اسم الصفحة هكذا: `[[أفكار المشروع]]`. ستجد في الروابط الخلفية الصفحات التي تشير إليها.",
        "استخدام دفتر اليوميات", "الكتابة والحفظ", "أمثلة على التنسيق", "عرض الروابط على خريطة", "تشغيل Open Clank في Minimal",
        "دليل الروابط في Obsidian", "ويكي النماذج اللغوية الكبيرة لأندريه كارباثي",
    ),
    "ko": (
        "내 저널 시작하기", "내 저널",
        "페이지와 사진, 참고 자료를 한곳에 모아 보세요. 관련 페이지끼리 연결해 두면 나중에 다시 찾기 쉬워요.",
        "편집기의 파일 사이드바(탐색기)에서 **새 저널 페이지**를 선택하세요. 페이지 이름을 `[[프로젝트 아이디어]]`처럼 쓰면 링크가 생겨요. 이 페이지로 연결되는 다른 페이지는 백링크에서 확인하세요.",
        "저널 사용법", "작성 및 저장", "서식 예시", "그래프에서 링크 보기", "Minimal에서 Open Clank 실행하기",
        "Obsidian 링크 안내", "Andrej Karpathy의 LLM Wiki",
    ),
    "ja": (
        "ジャーナルへようこそ", "あなたのジャーナル",
        "ページ、写真、出典をここにまとめましょう。関連するページをつないでおくと、後からたどれます。",
        "エディターのファイルサイドバー（エクスプローラー）で **新しいジャーナルページ** を選びます。ページ名を `[[企画のアイデア]]` のように書くとリンクになります。このページへのリンク元は、バックリンクで確認できます。",
        "ジャーナルの使い方", "編集と保存", "書式の例", "リンクをグラフで見る", "Minimal で Open Clank を起動する",
        "Obsidian のリンクガイド", "Andrej Karpathy の LLM Wiki",
    ),
    "zh-Hans": (
        "欢迎使用你的手记", "你的手记",
        "在这里收集页面、图片和参考资料。把相关页面连起来，以后就能顺着链接找回来。",
        "在编辑器的文件侧栏（资源管理器）中选择 **新建手记页**。输入页面名称时加上两层方括号，比如 `[[项目想法]]`，就能链接到那一页。想看哪些页面链接到了这里，可以查看反向链接。",
        "使用手记", "编写和保存", "格式示例", "在图谱中查看链接", "在 Minimal 中运行 Open Clank",
        "Obsidian 链接指南", "Andrej Karpathy 的 LLM Wiki",
    ),
    "zh-Hant": (
        "歡迎使用你的手記", "你的手記",
        "在這裡收集頁面、圖片和參考資料。把相關頁面連起來，之後就能順著連結找回來。",
        "在編輯器的檔案側邊欄（檔案總管）選取 **新增手記頁**。輸入頁面名稱時加上兩層方括號，例如 `[[專案點子]]`，就能連到那一頁。想知道哪些頁面連到這裡，可以查看反向連結。",
        "使用手記", "撰寫與儲存", "格式範例", "在圖譜中查看連結", "在 Minimal 中執行 Open Clank",
        "Obsidian 連結指南", "Andrej Karpathy 的 LLM Wiki",
    ),
    "ru": (
        "Добро пожаловать в журнал", "Ваш журнал",
        "Собирайте здесь страницы, изображения и ссылки на источники. Связывайте страницы на одну тему, чтобы потом легко к ним вернуться.",
        "В боковой панели редактора «Обозреватель» выберите **Новая страница журнала**. Чтобы добавить ссылку, напишите название страницы так: `[[Идеи для проекта]]`. В обратных ссылках видно, с каких страниц можно сюда перейти.",
        "Как пользоваться журналом", "Редактирование и сохранение", "Примеры оформления", "Связи на графе", "Запуск Open Clank в Minimal",
        "Руководство Obsidian по ссылкам", "LLM Wiki Андрея Карпаты",
    ),
    "hi": (
        "आपके जर्नल में स्वागत है", "आपका जर्नल",
        "यहाँ अपने पृष्ठ, चित्र और स्रोत रखें। एक ही विषय के पृष्ठों को आपस में जोड़ें ताकि बाद में उन्हें आसानी से ढूँढ सकें।",
        "संपादक के फ़ाइल साइडबार (एक्सप्लोरर) में **जर्नल का नया पृष्ठ** चुनें। लिंक बनाने के लिए पृष्ठ का नाम ऐसे लिखें: `[[परियोजना के विचार]]`। बैकलिंक में आप देख सकते हैं कि किन पृष्ठों से यहाँ पहुँचा जा सकता है।",
        "जर्नल का उपयोग", "लिखना और सहेजना", "स्वरूपण के उदाहरण", "ग्राफ़ में अपने लिंक देखें", "Minimal में Open Clank चलाएँ",
        "Obsidian की लिंक गाइड", "आंद्रेज कारपाथी की LLM Wiki",
    ),
    "es": (
        "Te damos la bienvenida a tu diario", "Tu diario",
        "Guarda aquí páginas, imágenes y fuentes. Enlaza las páginas que traten del mismo tema para volver a ellas más tarde.",
        "En la barra lateral de archivos del editor (Explorador), elige **Nueva página del diario**. Para crear un enlace, escribe el nombre de la página así: `[[Ideas para el proyecto]]`. Los enlaces entrantes te muestran qué páginas enlazan con esta.",
        "Cómo usar tu diario", "Escribir y guardar", "Ejemplos de formato", "Ver tus enlaces en el grafo", "Ejecutar Open Clank en Minimal",
        "Guía de enlaces de Obsidian", "LLM Wiki de Andrej Karpathy",
    ),
}
# The journal directions use shared Spanish vocabulary in both regional catalogs.
_COPY["es-419"] = _COPY["es"]

_MANUAL_PAGES = ("Journal", "Editor", "Markdown Formatting Demo", "Graph", "Setup and First Run")
_EXTERNAL = ("https://obsidian.md/help/links", "https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f")


def journal_welcome(locale: str | None) -> tuple[str, str]:
    name, heading, intro, directions, *labels = _COPY.get(locale, _COPY["en"])
    manual = " · ".join(f"[[OpenClank/{page}|{label}]]" for page, label in zip(_MANUAL_PAGES, labels))
    external = " · ".join(f"[{label}]({url})" for label, url in zip(labels[len(_MANUAL_PAGES):], _EXTERNAL))
    return f"{name}.md", f"# {heading}\n\n{intro}\n\n{directions}\n\n{manual}\n\n{external}\n"
