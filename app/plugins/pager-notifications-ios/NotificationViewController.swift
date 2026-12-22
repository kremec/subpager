import UIKit
import UserNotifications
import UserNotificationsUI

final class NotificationViewController: UIViewController, UNNotificationContentExtension {
  private let rows = UIStackView()
  private let inset: CGFloat = 16

  override func loadView() {
    let scroll = UIScrollView()
    view = scroll

    rows.axis = .vertical
    rows.spacing = 4
    rows.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(rows)

    NSLayoutConstraint.activate([
      rows.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: inset),
      rows.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -inset),
      rows.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: inset),
      rows.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -inset),
      rows.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -2 * inset),
    ])
  }

  func didReceive(_ notification: UNNotification) {
    loadViewIfNeeded()
    rows.arrangedSubviews.forEach { $0.removeFromSuperview() }

    let content = notification.request.content
    // iOS can truncate the display fields even when the APNs alert is complete.
    let aps = content.userInfo["aps"] as? [String: Any]
    let alert = aps?["alert"] as? [String: Any]
    let title = alert?["title"] as? String ?? content.title
    let body = alert?["body"] as? String ?? content.body
    for line in title.split(separator: "\n") {
      let heading = label(String(line), style: .headline)
      heading.accessibilityTraits.insert(.header)
      rows.addArrangedSubview(heading)
    }

    if !body.isEmpty {
      if let lastHeading = rows.arrangedSubviews.last {
        rows.setCustomSpacing(12, after: lastHeading)
      }
      rows.addArrangedSubview(label(body, style: .body))
    }
    view.setNeedsLayout()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    let width = view.bounds.width
    guard width > 2 * inset else { return }
    let size = rows.systemLayoutSizeFitting(
      CGSize(width: width - 2 * inset, height: 0),
      withHorizontalFittingPriority: .required,
      verticalFittingPriority: .fittingSizeLevel
    )
    let preferredSize = CGSize(width: width, height: ceil(size.height + 2 * inset))
    if preferredContentSize != preferredSize {
      preferredContentSize = preferredSize
    }
  }

  private func label(_ text: String, style: UIFont.TextStyle) -> UILabel {
    let label = UILabel()
    label.text = text
    label.font = .preferredFont(forTextStyle: style)
    label.adjustsFontForContentSizeCategory = true
    label.textColor = .label
    label.numberOfLines = 0
    return label
  }
}
