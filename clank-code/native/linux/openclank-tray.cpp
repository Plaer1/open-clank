#include <QApplication>
#include <QCommandLineParser>
#include <QDBusConnection>
#include <QFileInfo>
#include <QMenu>
#include <QProcess>
#include <QProcessEnvironment>
#include <QStandardPaths>
#include <QSystemTrayIcon>
#include <QTimer>
#include <QUrl>

static QIcon eyecon()
{
    // The status notifier sends raster sizes to the shell over D-Bus.
    const QIcon mark(":/open-clank-mark.svg");
    QIcon icon;
    for (int size : {16, 22, 24, 32, 48, 64, 128}) {
        QPixmap image = mark.pixmap(size, size);
        if (image.isNull())
            continue;
        icon.addPixmap(image);
    }
    return icon;
}

int main(int argc, char **argv)
{
    QApplication app(argc, argv);
    app.setApplicationName("Open Clank");
    QCommandLineParser parser;
    parser.setSingleDashWordOptionMode(QCommandLineParser::ParseAsLongOptions);
    parser.addHelpOption();
    parser.addOption({"appimage", "Control the server through the installed AppImage.", "path"});
    parser.addOption({"url", "Local application address.", "url", "http://127.0.0.1:7777"});
    parser.process(app);
    const QString name = "Open Clank";
    const QString unit = "openclank.service";
    const QString appimage = parser.value("appimage");
    const QUrl url(parser.value("url"));
    if (!url.isValid() || url.scheme() != "http" || url.host() != "127.0.0.1")
        return 1;
    app.setApplicationName(name);
    app.setQuitOnLastWindowClosed(false);
    if (!QDBusConnection::sessionBus().registerService("org.openclank.Tray"))
        return 1;

    const QIcon icon = eyecon();
    if (icon.isNull())
        return 1;
    QSystemTrayIcon tray(icon);
    tray.setToolTip(name + " — " + url.toString());
    QMenu menu;
    QProcessEnvironment hostEnvironment = QProcessEnvironment::systemEnvironment();
    if (!appimage.isEmpty()) {
        // Qt libraries and plugins bundled beside this tray are private.
        for (const auto *key : {"LD_LIBRARY_PATH", "QT_PLUGIN_PATH", "QT_QPA_PLATFORM_PLUGIN_PATH"})
            hostEnvironment.remove(key);
    }
    QProcess browser;
    browser.setProcessEnvironment(hostEnvironment);
    const QString gio = QStandardPaths::findExecutable("gio");
    const QString xdgOpen = QStandardPaths::findExecutable("xdg-open");
    const auto browserFailed = [&] {
        tray.showMessage(name, "Could not open the local app in your browser.");
    };
    QObject::connect(&browser, &QProcess::errorOccurred, [&](QProcess::ProcessError error) {
        if (error == QProcess::FailedToStart)
            browserFailed();
    });
    QObject::connect(&browser, &QProcess::finished, [&](int code, QProcess::ExitStatus status) {
        if (code == 0 && status == QProcess::NormalExit)
            return;
        if (browser.program() == gio && !xdgOpen.isEmpty()) {
            browser.start(xdgOpen, {url.toString()});
        } else {
            browserFailed();
        }
    });
    const auto open = [&] {
        if (browser.state() != QProcess::NotRunning)
            return;
        if (!gio.isEmpty())
            browser.start(gio, {"open", url.toString()});
        else if (!xdgOpen.isEmpty())
            browser.start(xdgOpen, {url.toString()});
        else
            browserFailed();
    };
    menu.addAction(name, open);
    menu.addSeparator();
    QAction *start = menu.addAction("Start server");
    QAction *stop = menu.addAction("Stop server");
    menu.addSeparator();
    QAction *trayOnly = menu.addAction("Quit tray only (server keeps running)");
    QAction *quit = menu.addAction("Quit " + name);

    QProcess service;
    service.setProcessEnvironment(hostEnvironment);
    bool quitAfterStop = false;
    const auto setBusy = [&](bool busy) {
        for (auto *action : {start, stop, trayOnly, quit})
            action->setEnabled(!busy);
    };
    const auto control = [&](const QString &command, bool exitOnSuccess) {
        if (service.state() != QProcess::NotRunning)
            return;
        quitAfterStop = exitOnSuccess;
        setBusy(true);
        if (appimage.isEmpty()) {
            service.start("systemctl", {"--user", command, unit});
        } else {
            QStringList args{"server", command};
            if (command == "start")
                args.append("--open-browser");
            service.start(appimage, args);
        }
    };
    const auto failed = [&] {
        quitAfterStop = false;
        setBusy(false);
        tray.showMessage(name, appimage.isEmpty() ? "Server control failed. Check " + unit + " logs."
                                                 : "Server control failed. Check the AppImage server log.");
    };
    QObject::connect(&service, &QProcess::errorOccurred, [&](QProcess::ProcessError error) {
        if (error == QProcess::FailedToStart)
            failed();
    });
    QObject::connect(&service, &QProcess::finished, [&](int code, QProcess::ExitStatus status) {
        if (code != 0 || status != QProcess::NormalExit)
            failed();
        else if (quitAfterStop)
            app.quit();
        else
            setBusy(false);
    });
    QObject::connect(start, &QAction::triggered, [&] { control("start", false); });
    QObject::connect(stop, &QAction::triggered, [&] { control("stop", false); });
    QObject::connect(quit, &QAction::triggered, [&] { control("stop", true); });
    QObject::connect(trayOnly, &QAction::triggered, &app, &QApplication::quit);
    QObject::connect(&tray, &QSystemTrayIcon::activated, [&](auto reason) {
        if (reason == QSystemTrayIcon::Trigger)
            open();
    });
    tray.setContextMenu(&menu);
    QTimer installed;
    if (!appimage.isEmpty()) {
        QObject::connect(&installed, &QTimer::timeout, [&] {
            if (!QFileInfo::exists(appimage))
                app.quit();
        });
        installed.start(3000);
    }
    tray.show();
    return app.exec();
}
