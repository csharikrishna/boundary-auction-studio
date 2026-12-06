import AuctionRoom from "../../../components/AuctionRoom";

export default async function RoomPage({ params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params;
  return <AuctionRoom roomId={roomId} />;
}
