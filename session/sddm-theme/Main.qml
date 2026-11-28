import QtQuick 2.0
import SddmComponents 2.0

Rectangle {
  id: root
  width: 640
  height: 480
  color: "#1a1b26"

  property string currentUser: userModel.lastUser
  property bool loginFailed: false
  // Sessions offered by the switcher: Omarchy (the uwsm Hyprland session) first and default,
  // then the others, minus bare compositor entries nobody should pick (plain Hyprland, plain labwc).
  property var sessions: {
    var list = [], omarchy = -1, uwsm = -1
    for (var i = 0; i < sessionModel.rowCount(); i++) {
      // SDDM SessionModel roles: FileRole = UserRole+2 (a path), NameRole = UserRole+4
      var file = (sessionModel.data(sessionModel.index(i, 0), Qt.UserRole + 2) || "").toString().split("/").pop()
      var name = (sessionModel.data(sessionModel.index(i, 0), Qt.UserRole + 4) || file).toString()
      if (file === "omarchy.desktop") { omarchy = i; continue }
      if (file.indexOf("uwsm") !== -1) { uwsm = i; continue }
      if (file === "hyprland.desktop" || file === "labwc.desktop") continue
      list.push({ index: i, name: name })
    }
    if (omarchy < 0) omarchy = uwsm
    if (omarchy >= 0) list.unshift({ index: omarchy, name: "Omarchy" })
    if (!list.length) list.push({ index: sessionModel.lastIndex, name: "Default" })
    return list
  }
  property int pick: 0
  property int sessionIndex: sessions[pick].index
  function cycle(d) { pick = (pick + d + sessions.length) % sessions.length }

  Connections {
    target: sddm
    function onLoginFailed() {
      root.loginFailed = true
      password.text = ""
      password.focus = true
    }
    function onLoginSucceeded() {
      root.loginFailed = false
    }
  }

  Column {
    anchors.centerIn: parent
    spacing: 40

    Image {
      id: logo
      source: "logo.png"
      width: Math.min(sourceSize.width, root.width * 0.8)
      height: sourceSize.width > 0 ? Math.round(width * sourceSize.height / sourceSize.width) : 0
      fillMode: Image.PreserveAspectFit
      anchors.horizontalCenter: parent.horizontalCenter
    }

    Row {
      anchors.horizontalCenter: parent.horizontalCenter
      spacing: 15

      Image {
        source: root.loginFailed ? "lock-failed.png" : "lock.png"
        width: 34
        height: 38
        fillMode: Image.PreserveAspectFit
        anchors.verticalCenter: parent.verticalCenter
      }

      Item {
        width: entry.width
        height: entry.height

        Image {
          id: entry
          source: root.loginFailed ? "entry-failed.png" : "entry.png"
          anchors.centerIn: parent
        }

        Row {
          anchors.left: parent.left
          anchors.leftMargin: 20
          anchors.verticalCenter: parent.verticalCenter
          spacing: 5

          Repeater {
            model: Math.min(password.text.length, 21)

            Image {
              source: "bullet.png"
              width: 7
              height: 7
            }
          }
        }

        TextInput {
          id: password
          anchors.fill: parent
          anchors.leftMargin: 20
          anchors.rightMargin: 20
          verticalAlignment: TextInput.AlignVCenter
          echoMode: TextInput.Password
          font.family: "JetBrainsMono Nerd Font"
          font.pixelSize: 24
          font.letterSpacing: 5
          passwordCharacter: "\u2022"
          color: "transparent"
          selectionColor: "transparent"
          selectedTextColor: "transparent"
          cursorDelegate: Item {}
          focus: true

          onTextChanged: root.loginFailed = false

          Keys.onPressed: {
            if (event.key === Qt.Key_Left || event.key === Qt.Key_Up || event.key === Qt.Key_Backtab) { root.cycle(-1); event.accepted = true; return }
            if (event.key === Qt.Key_Right || event.key === Qt.Key_Down || event.key === Qt.Key_Tab) { root.cycle(1); event.accepted = true; return }
            if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
              sddm.login(root.currentUser, password.text, root.sessionIndex)
              event.accepted = true
            }
          }
        }
      }
    }

    // Session switcher: arrow keys / Tab, or click the arrows.
    Row {
      anchors.horizontalCenter: parent.horizontalCenter
      spacing: 22
      visible: root.sessions.length > 1
      opacity: 0.75

      Text {
        text: "\u2039"; color: "#c0caf5"; font.family: "JetBrainsMono Nerd Font"; font.pixelSize: 28
        anchors.verticalCenter: parent.verticalCenter
        MouseArea { anchors.fill: parent; anchors.margins: -12; onClicked: { root.cycle(-1); password.forceActiveFocus() } }
      }
      Text {
        text: root.sessions[root.pick].name
        color: "#c0caf5"; font.family: "JetBrainsMono Nerd Font"; font.pixelSize: 20; font.letterSpacing: 3
        width: 260; horizontalAlignment: Text.AlignHCenter; elide: Text.ElideRight
        anchors.verticalCenter: parent.verticalCenter
      }
      Text {
        text: "\u203a"; color: "#c0caf5"; font.family: "JetBrainsMono Nerd Font"; font.pixelSize: 28
        anchors.verticalCenter: parent.verticalCenter
        MouseArea { anchors.fill: parent; anchors.margins: -12; onClicked: { root.cycle(1); password.forceActiveFocus() } }
      }
    }
  }

  Component.onCompleted: password.forceActiveFocus()
}
