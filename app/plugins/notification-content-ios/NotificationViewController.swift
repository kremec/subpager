import UIKit
import UserNotifications
import UserNotificationsUI

final class NotificationViewController: UIViewController, UNNotificationContentExtension {
  private let heading = UILabel()
  private let message = UILabel()
  private let rows = UIStackView()
  private let inset: CGFloat = 16

  override func loadView() {
    let scroll = UIScrollView()
    view = scroll

    rows.axis = .vertical
    rows.spacing = 8
    heading.font = .preferredFont(forTextStyle: .headline)
    heading.accessibilityTraits.insert(.header)
    message.font = .preferredFont(forTextStyle: .body)
    for label in [heading, message] {
      label.adjustsFontForContentSizeCategory = true
      label.numberOfLines = 0
      rows.addArrangedSubview(label)
    }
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
    let content = notification.request.content
    // iOS may shorten the display fields. Prefer the original push or local reminder text.
    let aps = content.userInfo["aps"] as? [String: Any]
    let alert = aps?["alert"] as? [String: Any]
    heading.text = alert?["title"] as? String ?? content.title
    message.text = alert?["body"] as? String ?? content.userInfo["message"] as? String ?? content.body
    message.isHidden = message.text?.isEmpty == true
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
}
