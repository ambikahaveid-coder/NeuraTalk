import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../services/api_service.dart';
import 'chat_attachments.dart';
import '../theme/app_theme.dart';

/// The message a reply quotes, shown at the top of the reply bubble.
class QuotedMessage extends StatelessWidget {
  const QuotedMessage({super.key, required this.quoted, required this.fromLabel, this.onTap});
  final Map quoted;
  final String fromLabel;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final type = quoted['messageType']?.toString();
    final icon = switch (type) {
      'image' => Icons.photo_outlined,
      'video' => Icons.videocam_outlined,
      'document' => Icons.description_outlined,
      'voice' => Icons.mic_none,
      'location' => Icons.location_on_outlined,
      _ => null,
    };
    return GestureDetector(
      onTap: onTap,
      child: Container(
        margin: const EdgeInsets.only(bottom: 6),
        padding: const EdgeInsets.fromLTRB(8, 6, 8, 6),
        decoration: BoxDecoration(
          color: AppColors.ink.withValues(alpha: 0.06),
          borderRadius: BorderRadius.circular(8),
          border: Border(left: BorderSide(color: AppColors.cyan, width: 3)),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
          Text(fromLabel, style: TextStyle(color: AppColors.cyan, fontSize: 12, fontWeight: FontWeight.w700)),
          const SizedBox(height: 2),
          Row(mainAxisSize: MainAxisSize.min, children: [
            if (icon != null) ...[Icon(icon, size: 14, color: AppColors.textSecondary), const SizedBox(width: 4)],
            Flexible(
              child: Text(quoted['content']?.toString() ?? '', maxLines: 2, overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
            ),
          ]),
        ]),
      ),
    );
  }
}

/// "Replying to …" strip above the message box.
class ReplyBar extends StatelessWidget {
  const ReplyBar({super.key, required this.message, required this.fromLabel, required this.onClose});
  final Map message;
  final String fromLabel;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
      decoration: BoxDecoration(color: AppColors.surface, border: Border(top: BorderSide(color: AppColors.border))),
      child: Row(children: [
        Icon(Icons.reply, color: AppColors.cyan, size: 20),
        const SizedBox(width: 8),
        Expanded(child: QuotedMessage(quoted: message, fromLabel: 'Replying to $fromLabel')),
        IconButton(tooltip: 'Cancel reply', icon: const Icon(Icons.close), onPressed: onClose),
      ]),
    );
  }
}

/// Tells the other side "typing…" at most every 3 seconds while typing.
class TypingPinger {
  TypingPinger(this.endpoint);
  final String endpoint;
  DateTime _last = DateTime.fromMillisecondsSinceEpoch(0);

  void onChanged(String text) {
    if (text.trim().isEmpty) return;
    final now = DateTime.now();
    if (now.difference(_last) < const Duration(seconds: 3)) return;
    _last = now;
    unawaited(ApiService.post(endpoint, {}).then<void>((_) {}).catchError((Object _) {}));
  }
}

/// Buttons under a business message (quick reply / website / call / copy code).
/// [onQuickReply] is null when the viewer can't tap them (the business itself).
/// Like WhatsApp: with more than 3 buttons, 2 show and "See all options" opens the rest.
class MessageButtonsView extends StatefulWidget {
  const MessageButtonsView({super.key, required this.buttons, this.onQuickReply, this.tappedId, this.offerEnded = false});
  final List buttons;
  /// A limited-time offer that has ended: its code can't be copied any more (like WhatsApp).
  final bool offerEnded;
  final void Function(Map button)? onQuickReply;
  /// The quick reply this customer already chose, if any.
  final String? tappedId;

  @override
  State<MessageButtonsView> createState() => _MessageButtonsViewState();
}

class _MessageButtonsViewState extends State<MessageButtonsView> {
  bool _all = false;

  Future<void> _open(BuildContext context, Map b) async {
    if (b['type'] == 'copy_code') {
      await Clipboard.setData(ClipboardData(text: '${b['code']}'));
      if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Copied ${b['code']}')));
      return;
    }
    final type = b['type'];
    final uri = type == 'url' ? Uri.tryParse('${b['url']}') : type == 'call' ? Uri.tryParse('tel:${'${b['phone']}'.replaceAll(' ', '')}') : null;
    if (uri == null) return;
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication) && context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text("Couldn't open that.")));
    }
  }

  @override
  Widget build(BuildContext context) {
    final list = widget.buttons.whereType<Map>().toList();
    if (list.isEmpty) return const SizedBox.shrink();
    final shown = list.length > 3 && !_all ? list.take(2).toList() : list;
    final tappedId = widget.tappedId;
    final onQuickReply = widget.onQuickReply;
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        for (final b in shown)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: OutlinedButton.icon(
              style: OutlinedButton.styleFrom(
                foregroundColor: AppColors.cyan,
                side: BorderSide(color: tappedId != null && tappedId == b['id'] ? AppColors.cyan : AppColors.border),
                visualDensity: VisualDensity.compact,
              ),
              icon: Icon(
                switch (b['type']) {
                  'url' => Icons.open_in_new,
                  'call' => Icons.call_outlined,
                  'copy_code' => Icons.content_copy,
                  _ => Icons.reply,
                },
                size: 16,
              ),
              label: Text(
                b['type'] == 'copy_code' ? (widget.offerEnded ? 'Offer ended' : '${b['title']}  ${b['code']}') : '${b['title']}',
                overflow: TextOverflow.ellipsis,
              ),
              onPressed: b['type'] == 'copy_code' && widget.offerEnded ? null : b['type'] == 'quick_reply'
                  ? (onQuickReply == null || tappedId != null ? null : () => onQuickReply(b))
                  : () => _open(context, b),
            ),
          ),
        if (list.length > 3 && !_all)
          TextButton.icon(
            onPressed: () => setState(() => _all = true),
            icon: const Icon(Icons.list, size: 16),
            label: const Text('See all options'),
          ),
      ]),
    );
  }
}

/// "Send location" under a business message that asked for it.
/// [onSend] is null for the business itself.
class LocationRequestView extends StatelessWidget {
  const LocationRequestView({super.key, this.onSend, this.sent = false});
  final VoidCallback? onSend;
  final bool sent;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: OutlinedButton.icon(
        style: OutlinedButton.styleFrom(foregroundColor: AppColors.cyan, side: BorderSide(color: AppColors.border), visualDensity: VisualDensity.compact),
        icon: Icon(sent ? Icons.check : Icons.location_on_outlined, size: 18),
        label: Text(sent ? 'Location sent' : 'Send location'),
        onPressed: sent ? null : onSend,
      ),
    );
  }
}

/// "typing…" in the chat header.
class TypingLabel extends StatelessWidget {
  const TypingLabel({super.key});
  @override
  Widget build(BuildContext context) =>
      Text('typing…', style: TextStyle(color: AppColors.green, fontSize: 13, fontWeight: FontWeight.w600));
}

/// List menu from a business: one button opens the options; the chosen one
/// goes back as the customer's reply. [onPick] is null for the business itself.
class MessageListView extends StatelessWidget {
  const MessageListView({super.key, required this.list, this.onPick, this.pickedId});
  final Map list;
  final void Function(Map row)? onPick;
  final String? pickedId;

  List<Map> get _sections => (list['sections'] as List? ?? const []).whereType<Map>().toList();

  Future<void> _open(BuildContext context) async {
    final row = await showModalBottomSheet<Map>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (sheet) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(sheet).size.height * 0.75),
          child: ListView(shrinkWrap: true, padding: const EdgeInsets.symmetric(vertical: 12), children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 8),
              child: Text('${list['button']}', style: TextStyle(color: AppColors.ink, fontSize: 17, fontWeight: FontWeight.w800)),
            ),
            for (final s in _sections) ...[
              if ((s['title'] ?? '').toString().isNotEmpty)
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 12, 20, 4),
                  child: Text('${s['title']}'.toUpperCase(), style: TextStyle(color: AppColors.cyan, fontSize: 12.5, fontWeight: FontWeight.w700)),
                ),
              for (final r in (s['rows'] as List? ?? const []).whereType<Map>())
                ListTile(
                  title: Text('${r['title']}', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
                  subtitle: (r['description'] ?? '').toString().isEmpty ? null : Text('${r['description']}', style: TextStyle(color: AppColors.textSecondary)),
                  trailing: Icon(pickedId == r['id'] ? Icons.radio_button_checked : Icons.radio_button_off, color: AppColors.cyan),
                  onTap: onPick == null || pickedId != null ? null : () => Navigator.pop(sheet, r),
                ),
            ],
          ]),
        ),
      ),
    );
    if (row != null) onPick?.call(row);
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: OutlinedButton.icon(
        style: OutlinedButton.styleFrom(foregroundColor: AppColors.cyan, side: BorderSide(color: AppColors.border), visualDensity: VisualDensity.compact),
        icon: const Icon(Icons.list, size: 18),
        label: Text('${list['button']}', overflow: TextOverflow.ellipsis),
        onPressed: () => _open(context),
      ),
    );
  }
}

/// A contact card a business shared: call the number.
class ContactCardView extends StatelessWidget {
  const ContactCardView({super.key, required this.contact});
  final Map contact;

  @override
  Widget build(BuildContext context) {
    final phone = '${contact['phone'] ?? ''}';
    return Container(
      margin: const EdgeInsets.only(top: 4),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(color: AppColors.blueTint, borderRadius: BorderRadius.circular(12)),
      child: Row(children: [
        CircleAvatar(backgroundColor: AppColors.cyan, child: const Icon(Icons.person, color: AppColors.onAccent)),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${contact['name']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700)),
            if ((contact['organization'] ?? '').toString().isNotEmpty)
              Text('${contact['organization']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
            Text(phone, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
          ]),
        ),
        IconButton(
          tooltip: 'Call',
          icon: Icon(Icons.call_outlined, color: AppColors.cyan),
          onPressed: () => launchUrl(Uri.parse('tel:${phone.replaceAll(' ', '')}'), mode: LaunchMode.externalApplication),
        ),
      ]),
    );
  }
}

String rupeesText(num paise) {
  final r = paise / 100;
  return '₹${r == r.roundToDouble() ? r.toStringAsFixed(0) : r.toStringAsFixed(2)}';
}

const _paymentStatusText = {
  'requested': 'Waiting for payment',
  'customer_paid': 'You said you paid · the business is checking',
  'paid': 'Paid ✓',
  'cancelled': 'Cancelled',
};

/// UPI payment request in a business chat. The customer pays straight to the
/// business's UPI ID in their own UPI app; NeuraTalk never touches the money.
class PaymentCardView extends StatefulWidget {
  const PaymentCardView({super.key, required this.payment, this.businessId, this.onChanged, this.businessView = false, this.onSettle});
  final Map payment;
  /// The business the customer is chatting with (customer view).
  final int? businessId;
  final VoidCallback? onChanged;
  /// The business itself is looking at the card.
  final bool businessView;
  /// Business view: mark "paid" or "cancelled".
  final void Function(String status)? onSettle;

  @override
  State<PaymentCardView> createState() => _PaymentCardViewState();
}

class _PaymentCardViewState extends State<PaymentCardView> {
  bool _busy = false;

  Map get p => widget.payment;

  Future<void> _pay() async {
    final uri = Uri.tryParse('${p['upiLink']}');
    var opened = false;
    if (uri != null) {
      try {
        opened = await launchUrl(uri, mode: LaunchMode.externalApplication);
      } catch (_) {}
    }
    if (!mounted || opened) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('No UPI app found. Pay ${rupeesText(p['amountPaise'] as num)} to ${p['upiId']} from any UPI app.')));
  }

  Future<void> _paid() async {
    final ctrl = TextEditingController();
    final ref = await showDialog<String>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text("I've paid"),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('The business will check that ${rupeesText(p['amountPaise'] as num)} reached them.'),
          const SizedBox(height: 12),
          TextField(
            controller: ctrl,
            maxLength: 30,
            decoration: const InputDecoration(labelText: 'UTR / reference (optional)', hintText: '12-digit number from your UPI app'),
          ),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(d, ctrl.text.trim()), child: const Text('Tell the business')),
        ],
      ),
    );
    if (ref == null || !mounted) return;
    setState(() => _busy = true);
    try {
      await ApiService.post('/api/messaging/business/${widget.businessId}/payment-requests/${p['requestId']}/paid', {if (ref.isNotEmpty) 'reference': ref});
      widget.onChanged?.call();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Could not send. Try again.')));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final status = '${p['status']}';
    final color = status == 'paid' ? AppColors.green : status == 'cancelled' ? AppColors.textMuted : AppColors.orange;
    final canPay = !widget.businessView && widget.businessId != null && status == 'requested';
    final open = status == 'requested' || status == 'customer_paid';
    return Container(
      margin: const EdgeInsets.only(top: 6),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Icon(Icons.currency_rupee, color: AppColors.cyan, size: 20),
          const SizedBox(width: 4),
          Expanded(child: Text(rupeesText(p['amountPaise'] as num), style: TextStyle(color: AppColors.ink, fontSize: 22, fontWeight: FontWeight.w800))),
        ]),
        if ((p['note'] ?? '').toString().isNotEmpty) Text('${p['note']}', style: TextStyle(color: AppColors.textSecondary)),
        const SizedBox(height: 4),
        Text('To ${p['payeeName']} · ${p['upiId']}', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
        const SizedBox(height: 6),
        Text(
          widget.businessView && status == 'customer_paid' ? 'Customer says they paid · check your bank' : widget.businessView && status == 'requested' ? 'Waiting for the customer' : (_paymentStatusText[status] ?? status),
          style: TextStyle(color: color, fontWeight: FontWeight.w700, fontSize: 13),
        ),
        if (canPay) ...[
          const SizedBox(height: 8),
          FilledButton.icon(onPressed: _busy ? null : _pay, icon: const Icon(Icons.payment), label: const Text('Pay with UPI app')),
          TextButton(onPressed: _busy ? null : _paid, child: const Text("I've paid")),
        ],
        if (widget.businessView && widget.onSettle != null && open) ...[
          const SizedBox(height: 8),
          Row(children: [
            Expanded(child: FilledButton(onPressed: () => widget.onSettle!('paid'), child: const Text('Money received'))),
            const SizedBox(width: 8),
            TextButton(onPressed: () => widget.onSettle!('cancelled'), child: const Text('Cancel')),
          ]),
        ],
      ]),
    );
  }
}


/// Media carousel from a business (like WhatsApp): swipeable photo/video
/// cards, each with text and a website or quick-reply button.
class MediaCarouselView extends StatelessWidget {
  const MediaCarouselView({super.key, required this.cards, this.onQuickReply, this.tappedId});
  final List cards;
  final void Function(Map button)? onQuickReply;
  final String? tappedId;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 300,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: cards.length,
        separatorBuilder: (_, __) => const SizedBox(width: 8),
        itemBuilder: (context, i) {
          final c = cards[i] as Map;
          final media = (c['media'] as Map?) ?? const {};
          final mime = '${media['mimeType'] ?? ''}';
          final path = '${media['url'] ?? ''}';
          return Container(
            width: 220,
            decoration: BoxDecoration(color: AppColors.background, borderRadius: BorderRadius.circular(12), border: Border.all(color: AppColors.border)),
            clipBehavior: Clip.antiAlias,
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              SizedBox(
                height: 130,
                child: mime.startsWith('video/')
                    ? ChatVideoAttachment(objectPath: path, name: 'Video')
                    : ChatImageAttachment(objectPath: path, name: 'Photo'),
              ),
              if ((c['body'] ?? '').toString().isNotEmpty)
                Padding(padding: const EdgeInsets.fromLTRB(10, 8, 10, 0), child: Text('${c['body']}', maxLines: 4, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.ink, fontSize: 13.5))),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6),
                child: MessageButtonsView(buttons: (c['buttons'] as List?) ?? const [], onQuickReply: onQuickReply, tappedId: tappedId),
              ),
            ]),
          );
        },
      ),
    );
  }
}

/// Several contact cards in one message: the first three, then "Show all".
class ContactCardsView extends StatefulWidget {
  const ContactCardsView({super.key, required this.contacts});
  final List contacts;

  @override
  State<ContactCardsView> createState() => _ContactCardsViewState();
}

class _ContactCardsViewState extends State<ContactCardsView> {
  bool _all = false;

  @override
  Widget build(BuildContext context) {
    final list = widget.contacts.whereType<Map>().toList();
    final shown = _all ? list : list.take(3).toList();
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      for (final c in shown) Padding(padding: const EdgeInsets.only(bottom: 6), child: ContactCardView(contact: c)),
      if (list.length > 3 && !_all)
        TextButton(onPressed: () => setState(() => _all = true), child: Text('Show all ${list.length} contacts')),
    ]);
  }
}

/// The business asked for a delivery address (India): a short form; sent back as a reply.
class AddressRequestView extends StatelessWidget {
  const AddressRequestView({super.key, this.onSend, this.sent = false});
  final Future<void> Function(Map<String, String> address)? onSend;
  final bool sent;

  static const states = ['Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry'];

  Future<void> _open(BuildContext context) async {
    final f = {for (final k in ['name', 'phone_number', 'house_number', 'floor_number', 'building_name', 'address', 'landmark_area', 'city', 'in_pin_code']) k: TextEditingController()};
    String? state;
    String? error;
    bool busy = false;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (sheet) => StatefulBuilder(builder: (sheet, setSheet) {
        Widget field(String key, String label, {TextInputType? type, int? max}) => Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: TextField(controller: f[key], keyboardType: type, maxLength: max, decoration: InputDecoration(labelText: label, counterText: '')),
            );
        Future<void> submit() async {
          final v = {for (final e in f.entries) e.key: e.value.text.trim()}..removeWhere((_, x) => x.isEmpty);
          if ((v['name'] ?? '').isEmpty || !RegExp(r'^\+?[0-9 ]{8,16}$').hasMatch(v['phone_number'] ?? '') || !RegExp(r'^[1-9][0-9]{5}$').hasMatch(v['in_pin_code'] ?? '')
              || (v['address'] ?? '').length < 3 || (v['city'] ?? '').length < 2 || state == null) {
            setSheet(() => error = 'Fill in name, phone, street, city, a 6-digit PIN code and the state.');
            return;
          }
          setSheet(() { busy = true; error = null; });
          try {
            await onSend!({...v, 'state': state!});
            if (sheet.mounted) Navigator.pop(sheet);
          } catch (e) {
            setSheet(() { busy = false; error = e is ApiException ? e.message : 'Could not send. Try again.'; });
          }
        }
        return Padding(
          padding: EdgeInsets.fromLTRB(20, 20, 20, MediaQuery.of(sheet).viewInsets.bottom + 20),
          child: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text('Delivery address', style: TextStyle(color: AppColors.ink, fontSize: 18, fontWeight: FontWeight.w700)),
            const SizedBox(height: 12),
            field('name', 'Full name', max: 80),
            field('phone_number', 'Phone number', type: TextInputType.phone, max: 16),
            Row(children: [Expanded(child: field('house_number', 'House / flat no.', max: 40)), const SizedBox(width: 8), Expanded(child: field('floor_number', 'Floor', max: 20))]),
            field('building_name', 'Building / apartment', max: 80),
            field('address', 'Street, area', max: 300),
            field('landmark_area', 'Landmark (optional)', max: 120),
            Row(children: [Expanded(child: field('city', 'City', max: 60)), const SizedBox(width: 8), Expanded(child: field('in_pin_code', 'PIN code', type: TextInputType.number, max: 6))]),
            DropdownButtonFormField<String>(
              value: state,
              isExpanded: true,
              decoration: const InputDecoration(labelText: 'State'),
              items: [for (final st in states) DropdownMenuItem(value: st, child: Text(st))],
              onChanged: (v) => setSheet(() => state = v),
            ),
            if (error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(error!, style: TextStyle(color: AppColors.red))),
            const SizedBox(height: 12),
            ElevatedButton(onPressed: busy ? null : submit, child: busy ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Send address')),
          ])),
        );
      }),
    );
    for (final c in f.values) {
      c.dispose();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: OutlinedButton.icon(
        style: OutlinedButton.styleFrom(foregroundColor: AppColors.cyan, side: BorderSide(color: AppColors.border), visualDensity: VisualDensity.compact),
        icon: Icon(sent ? Icons.check : Icons.home_outlined, size: 18),
        label: Text(sent ? 'Address sent' : 'Send address'),
        onPressed: sent || onSend == null ? null : () => _open(context),
      ),
    );
  }
}

/// A delivery address the customer sent (shown to the business).
class AddressCardView extends StatelessWidget {
  const AddressCardView({super.key, required this.address});
  final Map address;

  @override
  Widget build(BuildContext context) {
    String v(String k) => '${address[k] ?? ''}'.trim();
    final line1 = [v('house_number'), if (v('floor_number').isNotEmpty) 'Floor ${v('floor_number')}', v('building_name')].where((x) => x.isNotEmpty).join(', ');
    return Container(
      margin: const EdgeInsets.only(top: 6),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(color: AppColors.background, borderRadius: BorderRadius.circular(10), border: Border.all(color: AppColors.border)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('🏠 Delivery address', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text('${v('name')} · ${v('phone_number')}', style: TextStyle(color: AppColors.ink)),
        if (line1.isNotEmpty) Text(line1, style: TextStyle(color: AppColors.textSecondary)),
        Text([v('address'), v('landmark_area')].where((x) => x.isNotEmpty).join(', '), style: TextStyle(color: AppColors.textSecondary)),
        Text('${v('city')}, ${v('state')} ${v('in_pin_code')}', style: TextStyle(color: AppColors.textSecondary)),
      ]),
    );
  }
}


/// Has a limited-time offer ended?
bool offerHasEnded(Map? offer) {
  final at = DateTime.tryParse('${offer?['expiresAt'] ?? ''}');
  return at != null && !at.isAfter(DateTime.now());
}

/// "Ends in 2 days 5 hours" for a limited-time offer.
String offerCountdown(DateTime ends, DateTime now) {
  final d = ends.difference(now);
  if (d.inSeconds <= 0) return 'Offer ended';
  String part(int n, String w) => '$n $w${n == 1 ? '' : 's'}';
  if (d.inDays > 0) return 'Ends in ${part(d.inDays, 'day')}${d.inHours % 24 > 0 ? ' ${part(d.inHours % 24, 'hour')}' : ''}';
  if (d.inHours > 0) return 'Ends in ${part(d.inHours, 'hour')}${d.inMinutes % 60 > 0 ? ' ${part(d.inMinutes % 60, 'minute')}' : ''}';
  return 'Ends in ${part(d.inMinutes < 1 ? 1 : d.inMinutes, 'minute')}';
}

/// The offer line and countdown above a limited-time offer (WhatsApp limited_time_offer).
class OfferBannerView extends StatefulWidget {
  const OfferBannerView({super.key, required this.offer});
  final Map offer;

  @override
  State<OfferBannerView> createState() => _OfferBannerViewState();
}

class _OfferBannerViewState extends State<OfferBannerView> {
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    if (widget.offer['expiresAt'] != null) _tick = Timer.periodic(const Duration(seconds: 30), (_) { if (mounted) setState(() {}); });
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ends = DateTime.tryParse('${widget.offer['expiresAt'] ?? ''}');
    final ended = offerHasEnded(widget.offer);
    return Container(
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: ended ? AppColors.border.withValues(alpha: 0.3) : AppColors.cyan.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: ended ? AppColors.border : AppColors.cyan.withValues(alpha: 0.4)),
      ),
      child: Row(children: [
        Icon(Icons.local_offer_outlined, size: 18, color: ended ? AppColors.textMuted : AppColors.cyan),
        const SizedBox(width: 8),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${widget.offer['text'] ?? ''}', style: TextStyle(color: ended ? AppColors.textMuted : AppColors.ink, fontSize: 14, fontWeight: FontWeight.w700)),
            if (ends != null) Text(offerCountdown(ends, DateTime.now()), style: TextStyle(color: AppColors.textSecondary, fontSize: 12)),
          ]),
        ),
      ]),
    );
  }
}

/// A business asks to call you (WhatsApp call permission request): allow for
/// 7 days, always, or not. Also shown after missed calls so you can change it.
class CallPermissionView extends StatefulWidget {
  const CallPermissionView({super.key, this.answered, this.onAnswer, this.title = 'Allow calls from this business?'});
  /// Your answer, when you already replied.
  final String? answered;
  final Future<void> Function(String response, bool permanent)? onAnswer;
  final String title;

  @override
  State<CallPermissionView> createState() => _CallPermissionViewState();
}

class _CallPermissionViewState extends State<CallPermissionView> {
  String? _busy;
  String? _error;

  Future<void> _go(String key, String response, bool permanent) async {
    if (widget.onAnswer == null) return;
    setState(() { _busy = key; _error = null; });
    try {
      await widget.onAnswer!(response, permanent);
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Could not save. Try again.');
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Widget _button(String key, String label, IconData icon, String response, bool permanent) => Padding(
        padding: const EdgeInsets.only(top: 6),
        child: OutlinedButton.icon(
          onPressed: widget.onAnswer == null || _busy != null ? null : () => _go(key, response, permanent),
          icon: _busy == key ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : Icon(icon, size: 18),
          label: Text(label),
        ),
      );

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
        Row(children: [
          Icon(Icons.call_outlined, size: 18, color: AppColors.cyan),
          const SizedBox(width: 6),
          Expanded(child: Text(widget.title, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700))),
        ]),
        if (widget.answered != null)
          Padding(padding: const EdgeInsets.only(top: 6), child: Text(widget.answered!, style: TextStyle(color: AppColors.textSecondary)))
        else ...[
          _button('temp', 'Allow for 7 days', Icons.call_outlined, 'accept', false),
          _button('always', 'Always allow', Icons.call_outlined, 'accept', true),
          _button('no', "Don't allow", Icons.phone_disabled_outlined, 'reject', false),
        ],
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text(_error!, style: TextStyle(color: AppColors.red, fontSize: 12))),
      ]),
    );
  }
}

/// "Calls from this business: Allowed for 7 days / Always / Not allowed".
String callPermissionLabel(Map? p) {
  final status = p?['status'];
  if (status == 'permanent') return 'Always allowed';
  if (status == 'temporary') {
    final until = DateTime.tryParse('${p?['expiresAt']}')?.toLocal();
    return until == null ? 'Allowed' : 'Allowed until ${until.day}/${until.month}';
  }
  return 'Not allowed';
}
