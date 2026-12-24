// What each field of the packet decoder is for, in a sentence or two, for the Explain tab's
// "Every field" list. The decoder's own notes say what a field's value means in this packet;
// these say what the field is, whatever its value. Keyed by the decoder's layer and field names:
// `tests/packet-fields.test.ts` checks that every field the decoder writes has one.
//
// As in the rest of the Explain tab, only what the standards say is stated as fact, with the
// standard named where it helps; nothing about a device's configuration is guessed.

const PORT_SOURCE = 'The sending program’s port. A reply goes back to it, so a client usually takes any free port from a high range.';
const PORT_DESTINATION = 'The port of the service the segment is for, which tells the receiving host which program gets it: 443 for HTTPS, 53 for DNS, 4789 for VXLAN.';
const PARTNER = 'What this side last heard from the other side, repeated back to it.';

const NOTES: Record<string, Record<string, string>> = {
	Ethernet: {
		Destination: 'The MAC address the frame is for. A switch forwards by it. When the lowest bit of the first byte is set, it is a group address: multicast, or ff:ff:ff:ff:ff:ff for broadcast.',
		Source: 'The MAC address of the interface that put the frame on this link. A switch learns which port leads to it from this field. A router writes its own when it forwards a packet, so the source changes at every routed hop.',
		EtherType: 'Which protocol the frame carries: 0x0800 IPv4, 0x86dd IPv6, 0x0806 ARP, 0x8100 a VLAN tag.',
		Length: 'A value of 1500 or less is a length, not an EtherType: this is an IEEE 802.3 frame, and the LLC header after it says what it carries.',
	},
	'802.1Q tag': {
		Priority: 'The class of service, 0 to 7 (PCP, IEEE 802.1Q), which switches can queue the frame by.',
		'Drop eligible': 'Marks a frame a switch may drop first when a queue is full (DEI).',
		VLAN: 'The VLAN ID, 12 bits. 1 to 4094 are VLANs; 0 means the tag carries only a priority, and 4095 is reserved.',
		EtherType: 'What follows the tag. The tag is put between the source address and the frame’s own EtherType, which moves here.',
	},
	'Cisco TrustSec': {
		Version: 'The version of Cisco’s metadata header.',
		'Security group tag': 'The security group of the traffic’s source, carried between TrustSec switches so policy can be applied by group rather than by address.',
		EtherType: 'What follows the metadata header.',
	},
	IPv4: {
		Version: 'Always 4 in an IPv4 header: the first four bits are how a receiver tells IPv4 from IPv6.',
		'Header length': 'In 4-byte words: 5 is the usual 20 bytes, and 15, 60 bytes, the most, with options.',
		DSCP: 'Differentiated services code point, the top 6 bits of the second byte: the class routers may queue the packet by (RFC 2474). The other 2 bits are ECN, for marking congestion.',
		'Total length': 'The whole packet in bytes, header and data, at most 65,535. A frame may carry bytes after it, padding the frame to its minimum size.',
		Identification: 'A number the sender gives each packet. Every fragment of a packet keeps it, so the receiver knows which fragments go together.',
		Flags: 'Three bits: one reserved, DF (do not fragment) and MF (more fragments). A router that cannot forward a packet with DF set whole drops it and sends back “fragmentation needed” with its MTU: that is how a sender finds the largest packet the path takes (RFC 1191). MF is set on every fragment but the last.',
		'Fragment offset': 'Where this fragment’s data belongs in the original packet, in 8-byte units: 0 for a whole packet and for the first fragment.',
		'Time to live': 'Each router lowers it by one and drops the packet at zero, sending back “time exceeded”, so a packet caught in a loop does not circle for ever. Traceroute sends packets with a time to live of 1, 2, 3 and so on to hear from each router in turn.',
		Protocol: 'What the data after the header is: 1 ICMP, 6 TCP, 17 UDP, 47 GRE, 50 ESP.',
		Checksum: 'Covers the header only, not the data. Each router changes the time to live, so it computes the checksum again at every hop.',
		Source: 'The address of the host that sent the packet. Routers do not change it; NAT does.',
		Destination: 'The address the packet is going to. Each router picks the next hop for it from its routing table, by the longest matching prefix.',
		Options: 'Optional settings after the fixed 20 bytes, such as router alert. They are rare, and the header length counts them.',
	},
	IPv6: {
		Version: 'Always 6 in an IPv6 header: the first four bits are how a receiver tells IPv6 from IPv4.',
		DSCP: 'The top 6 bits of the traffic class, with the same meaning as in IPv4: the class routers may queue the packet by (RFC 2474). The other 2 bits are ECN.',
		'Flow label': 'A number the sender may give every packet of one flow, so routers balancing load can keep the flow on one path without reading further into the packet (RFC 6437). 0 means not set.',
		'Payload length': 'The bytes after the fixed 40-byte header, extension headers included. Unlike IPv4’s total length, it leaves the header out.',
		'Next header': 'What follows: an extension header, or the transport, numbered as IPv4’s protocol field (6 TCP, 17 UDP, 58 ICMPv6).',
		'Hop limit': 'IPv6’s time to live: each router lowers it by one and drops the packet at zero, sending back “time exceeded”.',
		Source: 'The address of the host that sent the packet.',
		Destination: 'The address the packet is going to; addresses in ff00::/8 are multicast. IPv6 has no broadcast.',
	},
	'IPv6 extension': {
		'Next header': 'What follows this extension header: another one, or the transport.',
		Length: 'The size of this extension header.',
		'Routing type': 'The kind of routing header: 4 is segment routing (SRv6, RFC 8754).',
		'Segments left': 'How many of the listed nodes the packet still has to visit.',
		'Fragment offset': 'Where this fragment’s data belongs in the original packet, counted in bytes here (sent in 8-byte units). In IPv6 only the sender fragments, never a router.',
		'More fragments': 'Set on every fragment but the last.',
		Identification: 'The same in every fragment of one packet, so the receiver knows which go together.',
	},
	ARP: {
		Operation: '1 is a request, asking who has the target IP address; 2 is the reply.',
		'Sender MAC': 'The MAC address of the host sending this ARP message. The receiver may store it with the sender IP, so a request also teaches the target where the asker is.',
		'Sender IP': 'The IPv4 address of the host sending this message. When it equals the target IP, the message announces the sender’s own address (gratuitous ARP).',
		'Target MAC': 'In a request, the address being looked for, so left as zeros. In a reply, the MAC address of the host that asked.',
		'Target IP': 'In a request, the address whose MAC address is wanted. In a reply, the address of the host that asked.',
	},
	ICMP: {
		Type: 'The kind of message: 8 echo request and 0 echo reply (ping), 3 destination unreachable, 11 time exceeded, 5 redirect.',
		Code: 'The reason within the type: for destination unreachable, 1 host unreachable, 3 port unreachable, 4 fragmentation needed.',
		Checksum: 'Covers the ICMP message, header and data.',
		Identifier: 'Chosen by the program that pings, so it can tell its own replies from another ping’s.',
		'Sequence number': 'Counts the requests, so ping can tell which reply answers which request, and which were lost.',
		'Next-hop MTU': 'In “fragmentation needed”: the MTU of the link the packet did not fit, so the sender can send smaller packets (RFC 1191).',
		'Use gateway': 'In a redirect: a better first router for this destination, on the sender’s own network.',
	},
	ICMPv6: {
		Type: 'The kind of message: 128 echo request and 129 echo reply, 1 destination unreachable, 2 packet too big, 3 time exceeded, 133 to 137 neighbor discovery.',
		Code: 'The reason within the type, as for destination unreachable: 4 port unreachable.',
		Checksum: 'Covers the message and, unlike ICMP for IPv4, a pseudo-header of the IPv6 addresses, length and next header.',
		Identifier: 'Chosen by the program that pings, so it can tell its own replies from another ping’s.',
		'Sequence number': 'Counts the requests, so ping can tell which reply answers which request, and which were lost.',
		MTU: 'In “packet too big”, the MTU of the link the packet did not fit; the sender sends smaller packets from then on. In a router advertisement, the MTU hosts should use on this link.',
		'Hop limit': 'In a router advertisement, the hop limit hosts should give their packets; 0 leaves it to them.',
		Flags: 'In a router advertisement, M says to take addresses from DHCPv6 and O other settings. In a neighbor advertisement: router, solicited (an answer to a solicitation) and override (replace an address already stored).',
		'Router lifetime': 'How long, in seconds, hosts may use this router as their default router; 0 means it is not one.',
		Target: 'The address being looked up, or announced in an advertisement.',
		'Source link-layer address': 'The sender’s MAC address, given so the receiver does not have to ask for it before replying.',
		'Target link-layer address': 'The MAC address for the target address: the answer neighbor discovery was asked for.',
		Prefix: 'A prefix on this link, with its flags: on-link means hosts reach it directly, and SLAAC means hosts may make their own addresses in it.',
		'DNS servers': 'DNS resolvers for hosts on the link (RDNSS, RFC 8106).',
	},
	UDP: {
		'Source port': PORT_SOURCE,
		'Destination port': PORT_DESTINATION,
		Length: 'The header and data in bytes: 8 more than the data.',
		Checksum: 'Covers the header, the data and a pseudo-header of the IP addresses. 0 means no checksum, which IPv4 allows; IPv6 allows it only for tunnels (RFC 6935).',
	},
	TCP: {
		'Source port': PORT_SOURCE,
		'Destination port': PORT_DESTINATION,
		'Sequence number': 'The number of this segment’s first data byte. Each side counts the bytes it sends from a starting number it picks at random.',
		Acknowledgment: 'With ACK set, the next byte this side expects from the other: everything before it has arrived.',
		'Header length': 'In 4-byte words, options included: 5 is 20 bytes with no options.',
		Flags: 'SYN opens a connection and FIN closes it; RST aborts it; ACK says the acknowledgment number is in use; PSH asks for the data to be passed on at once.',
		Window: 'How many more bytes the sender of this segment can take, before scaling by the window scale agreed in the handshake.',
		Checksum: 'Covers the header, the data and a pseudo-header of the IP addresses. Unlike UDP’s, it is never left out.',
		'Urgent pointer': 'With URG set, where urgent data ends. It is hardly used now.',
		'Option: MSS': 'The largest segment this side will take, sent only with SYN. Each side sends no more than the other’s.',
		'Option: window scale': 'Lets the window go past 65,535 bytes: this side’s window values are to be multiplied by 2 to this power. Sent only with SYN (RFC 7323).',
		'Option: SACK permitted': 'This side can take selective acknowledgments (RFC 2018). Sent only with SYN.',
		'Option: SACK': 'Blocks of data that arrived after a gap, so the sender resends only what is missing (RFC 2018).',
		'Option: timestamps': 'The sender’s clock and the last one heard from the other side, used to measure the round trip and to tell old segments from new ones when sequence numbers wrap (RFC 7323).',
	},
	VXLAN: {
		Flags: 'The I flag says the VNI is valid; the other bits are reserved (RFC 7348).',
		'Group policy ID': 'The group of the inner frame’s source, from the VXLAN group policy extension (an IETF draft), for policy by group.',
		VNI: 'The 24-bit VXLAN network identifier: which layer 2 segment the inner frame belongs to. 24 bits allow about 16 million, against 4094 VLANs.',
	},
	GRE: {
		Protocol: 'The EtherType of what GRE carries: 0x0800 IPv4, 0x86dd IPv6, 0x88be ERSPAN.',
		Checksum: 'Optional: covers the GRE header and what it carries.',
		Key: 'Optional: a number both ends set, which tells tunnels between the same two addresses apart.',
		'Sequence number': 'Optional: counts packets, so the receiver can find lost or reordered ones.',
	},
	ERSPAN: {
		VLAN: 'The VLAN of the frame that was mirrored.',
		'Session ID': 'The monitor session that mirrored the frame, as set on the switch, so a collector can tell sessions apart.',
		'Port index': 'The port the frame was mirrored from, as the switch numbers its ports.',
		Timestamp: 'When the switch mirrored the frame, in units it sets.',
		'Security group tag': 'The security group of the mirrored frame, where the switch carries one.',
	},
	MPLS: {
		Label: 'Four bytes: a 20-bit label, 3 bits of traffic class, a bit marking the last label of the stack, and a time to live. Each router swaps or removes the top label, forwarding by the label alone. Labels 0 to 15 are reserved.',
	},
	ESP: {
		SPI: 'Security parameter index: picks the security association at the receiver, and with it the keys and algorithms.',
		'Sequence number': 'Counts packets in the security association, so the receiver can reject a packet replayed by someone else.',
		'Encrypted data': 'The protected packet, padding and next header, then the integrity check. Only the ends that hold the keys can read it.',
	},
	LLC: {
		'Destination SAP': 'Service access point: which protocol the frame is for. 0x42 is spanning tree, 0xaa means a SNAP header follows.',
		'Source SAP': 'The service access point of the sender, usually the same as the destination’s.',
	},
	'LLC and SNAP': {
		Organization: 'The OUI of whoever defined the protocol number after it: 00:00:0c is Cisco, 00:00:00 means the number is an EtherType.',
		Protocol: 'The protocol number, as that organization defines it: for Cisco, 0x2000 is CDP and 0x010b PVST+.',
	},
	'Spanning tree': {
		Version: '0 is STP (IEEE 802.1D), 2 RSTP, 3 MSTP.',
		Type: 'Configuration BPDU, topology change notification, or the RSTP and MSTP BPDU.',
		Flags: 'Topology change and its acknowledgment, and in RSTP the port’s role, whether it is learning or forwarding, and the proposal and agreement that let a link start forwarding at once.',
		'Root bridge': 'The bridge ID of the bridge the sender takes as the root of the tree.',
		'Root path cost': 'The sender’s cost to the root: the costs of the links on its way there, added up. 0 from the root itself.',
		'Sending bridge': 'The bridge ID of the bridge that sent this BPDU.',
		Port: 'The priority and number of the port that sent it. Between two links from the same bridge, the lower value wins.',
		'Message age': 'How long ago the root sent this information, in seconds; each bridge adds to it.',
		'Max age': 'How long a bridge keeps this information without hearing it again: 20 s by default.',
		'Hello time': 'How often the root sends BPDUs: 2 s by default.',
		'Forward delay': 'How long a port spends listening and then learning before it forwards, in classic STP: 15 s each by default.',
		VLAN: 'The VLAN this BPDU is for, in Cisco’s PVST+, which runs one tree per VLAN.',
	},
	LLDP: {
		'Chassis ID': 'Names the sending device, often by a MAC address.',
		'Port ID': 'Names the port the message was sent from.',
		'Time to live': 'How long, in seconds, the neighbor keeps this information unless a new message comes; 0 removes it at once.',
		'Port description': 'The port’s description, as set on the device.',
		'System name': 'The device’s hostname.',
		'System description': 'The device’s own description, often its model and software version.',
		'Management address': 'An address at which the device can be managed.',
		'Port VLAN': 'The port’s untagged VLAN (IEEE 802.1 extension).',
	},
	LACP: {
		Version: 'The LACP version.',
		'Actor system': 'This side’s system priority and MAC address. The system with the lower value decides which ports join the bundle.',
		'Actor key': 'Ports with the same key on one system can be bundled together; only equal keys matter, not the number itself.',
		'Actor port': 'The priority and number of this port. When more ports could join than may be active, those with the lower priority value join.',
		'Actor state': 'Eight bits: active or passive, short or long timeout, aggregatable, in sync, collecting, distributing, defaulted and expired. A port carries traffic once it is in sync, collecting and distributing.',
		'Partner system': PARTNER,
		'Partner key': PARTNER,
		'Partner port': PARTNER,
		'Partner state': PARTNER,
	},
	CDP: {
		Version: 'The CDP version, 1 or 2.',
		'Hold time': 'How long, in seconds, the neighbor keeps this entry unless a new message comes.',
		'Device ID': 'The sending device’s name, usually its hostname.',
		Addresses: 'The sending device’s addresses on this interface.',
		'Port ID': 'The port the message was sent from.',
		Software: 'The device’s software version.',
		Platform: 'The device’s model.',
		'VTP domain': 'The VTP domain the device belongs to.',
		'Native VLAN': 'The sending port’s untagged VLAN. When it differs from this side’s, untagged frames end up in a different VLAN on each end.',
		Duplex: 'The sending port’s duplex; a mismatch with this side can cause errors and slow traffic.',
		'Management addresses': 'Addresses at which the device can be managed.',
	},
	DHCP: {
		Message: 'The DHCP message type, from option 53: discover, offer, request and ACK in the usual exchange, and decline, NAK, release and inform.',
		'Transaction ID': 'Picked by the client and repeated in every message of one exchange, so it can match the replies to its own requests.',
		'Broadcast flag': 'Set by a client that cannot take a unicast reply before it has an address, asking for the reply as a broadcast.',
		'Client MAC': 'The client’s hardware address. A relay forwards the message from its own address, but this field keeps the client’s, and the server leases to it.',
		'Client address': 'An address the client already has and uses, as when it renews its lease.',
		'Offered address': 'The address the server gives the client (yiaddr).',
		'Next server': 'The server to load a boot file from, for network boot.',
		'Relay agent': 'The address of the relay that forwarded the message (giaddr). The server picks the scope to lease from by it.',
		'Subnet mask': 'Option 1: the mask of the client’s network.',
		Router: 'Option 3: the client’s default gateway, or several in order of preference.',
		'DNS servers': 'Option 6: the resolvers the client should use.',
		Hostname: 'Option 12: the client’s name.',
		'Domain name': 'Option 15: the domain the client is in, for names without one.',
		'Requested address': 'Option 50: the address the client asks for, as the one it was offered or had before.',
		'Lease time': 'Option 51: how long the client may use the address. By default it starts renewing after half that time (RFC 2131).',
		'Server identifier': 'Option 54: the server that sent the message. The client names the server it chose in its request.',
		'Vendor class': 'Option 60: names the kind of client, such as a phone or access point, so the server can give it its own options.',
		'Relay agent information': 'Option 82: added by a relay or switch, saying which port and device the request came in on (RFC 3046).',
	},
	DNS: {
		'Transaction ID': 'Picked by the client at random and repeated in the answer, so it can match the answer to its query.',
		Message: 'Query or response, with its flags: recursion desired, recursion available, authoritative answer, truncated.',
		Result: 'The response code: no error, NXDOMAIN (no such name), SERVFAIL (the server failed), REFUSED.',
		Question: 'The name and record type asked for.',
		Answers: 'The records that answer the question.',
	},
	TLS: {
		'Record type': 'What the record holds: a handshake message, change cipher spec, an alert or application data.',
		'Record version': 'The TLS version written on the record. TLS 1.3 writes an older version here, 1.2 (or 1.0 in a first client hello), for middleboxes that would drop a version they do not know (RFC 8446).',
		'Record length': 'The bytes of the record after its 5-byte header.',
		Alert: 'An alert: a warning or a fatal error, such as a certificate the other side did not accept.',
		Handshake: 'The handshake message: client hello and server hello begin the connection.',
		'Server name': 'The hostname the client asks for (SNI), sent in the clear so the server can pick its certificate.',
	},
};

// Fields of a part the decoder does not read inside, and of a header cut short.
const DATA: Record<string, string> = {
	Length: 'The number of bytes in this part. The decoder does not read inside it.',
	Text: 'The start of these bytes read as text, as most of them are printable.',
};
const CAPTURED = 'How many of the bytes this header needs are in the capture. A capture cut short, or taken with a small snapshot length, leaves the rest out.';

// The decoder's layer name to the key of `NOTES`.
function noteKey(layer: string): string {
	const name = layer.replace(/^Original /, '');
	if (name === 'QinQ outer tag') return '802.1Q tag';
	if (name.startsWith('ERSPAN')) return 'ERSPAN';
	if (/^IPv6 (hop-by-hop|routing|fragment|destination)/.test(name) || name === 'AH') return 'IPv6 extension';
	return name;
}

export function fieldNote(layer: string, field: string): string | undefined {
	if (field === 'Captured') return CAPTURED;
	const notes = NOTES[noteKey(layer)];
	if (!notes) return DATA[field];
	if (notes[field]) return notes[field];
	if (/^Label \d+$/.test(field)) return notes.Label;
	if (field.startsWith('Option: ')) return 'A TCP option the decoder names but does not read further.';
	// A known protocol the decoder left as data, as when its message is too short.
	return DATA[field];
}
