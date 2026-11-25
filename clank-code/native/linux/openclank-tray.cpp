#include <QApplication>
#include <QCommandLineParser>
#include <QDBusConnection>
#include <QDesktopServices>
#include <QDir>
#include <QMenu>
#include <QProcess>
#include <QSystemTrayIcon>
#include <QUrl>

static QIcon eyecon(bool testing)
{
    // The status notifier sends raster sizes to the shell over D-Bus.
    const QIcon mark(testing ? ":/open-clank-testing.svg" : ":/open-clank-mark.svg");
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
    parser.addOption({"testing", "Control the private Open Clank testing instance."});
    parser.process(app);
    const bool testing = parser.isSet("testing");
    const QString name = testing ? "Open Clank Testing" : "Open Clank";
    const QString unit = testing ? "openclank-testing.service" : "openclank.service";
    const QUrl url(testing ? "http://127.0.0.2:7787" : "http://127.0.0.1:7777");
    app.setApplicationName(name);
    app.setQuitOnLastWindowClosed(false);
    if (!QDBusConnection::sessionBus().registerService(testing ? "org.openclank.TestingTray" : "org.openclank.Tray"))
        return 1;

    const QIcon icon = eyecon(testing);
    if (icon.isNull())
        return 1;
    QSystemTrayIcon tray(icon);
    tray.setToolTip(name + " — " + url.toString());
    QMenu menu;
    const auto open = [&] {
        const bool launched = testing
            ? QProcess::startDetached(QDir::home().filePath(".local/bin/open-clank-launch-testing"), {"-testing"})
            : QDesktopServices::openUrl(url);
        if (!launched)
            tray.showMessage(name, "Could not open the local app in your browser.");
    };
    menu.addAction(name, open);
    menu.addSeparator();
    QAction *start = menu.addAction("Start server");
    QAction *stop = menu.addAction("Stop server");
    menu.addSeparator();
    QAction *trayOnly = menu.addAction("Quit tray only (server keeps running)");
    QAction *quit = menu.addAction("Quit " + name);

    QProcess service;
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
        service.start("/usr/bin/systemctl", {"--user", command, unit});
    };
    const auto failed = [&] {
        quitAfterStop = false;
        setBusy(false);
        tray.showMessage(name, "Server control failed. Check " + unit + " logs.");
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
    tray.show();
    return app.exec();
}
